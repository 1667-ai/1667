import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cp, rename, symlink } from "node:fs/promises";
import type { Browser, Page } from "playwright-core";
import { DRY_RUN_WORD_DELAY_VARIABLE } from "../../server/providers.js";
import { cleanupWebProcesses, scratchProject, spawnWeb, STANDALONE_ENTRY } from "../test/web-e2e-fixture.js";
import {
  afterAllHook, cleanupWebUiPages, collectPageDiagnostics, launchChrome, openInspectionApi,
  openTestPage, seedForkedStory
} from "./web-ui-fixture.js";

let browser: Browser | undefined;
afterAllHook(async () => { await browser?.close(); });
afterEach(async () => {
  await cleanupWebUiPages();
  await cleanupWebProcesses();
});

async function openFixture(wordDelay = 5) {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"],
    { ...project.env, [DRY_RUN_WORD_DELAY_VARIABLE]: String(wordDelay) });
  const api = await openInspectionApi(web);
  const { storyId, b1, b2 } = await seedForkedStory(api);
  const fact = (await api.createFact(storyId, { name: "Mira", tag: "Residents", text: "Mira is at home." })).facts[0]!;
  await api.createFactState!(storyId, fact.id, { anchorPartId: b1, text: "Mira is at the gate." });
  await api.createFactState!(storyId, fact.id, { anchorPartId: b2, text: "Mira is dead." });
  browser ??= await launchChrome();
  const page = await openTestPage(browser, { viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(8_000);
  const diagnostics = await collectPageDiagnostics(page);
  const requests: string[] = [];
  page.on("websocket", (socket) => socket.on("framesent", ({ payload }) => {
    if (typeof payload === "string" && payload.includes('"suggestFactStates"')) requests.push(payload);
  }));
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();
  await goToStory(page, storyId, "Forked Story");
  return { page, storyId, api, requests, diagnostics, project, web };
}

async function goToStory(page: Page, storyId: string, title: string) {
  await page.evaluate((id) => { location.hash = `#/story/${id}`; }, storyId);
  await page.getByRole("heading", { name: title }).waitFor();
}

const toggle = (page: Page, enabled: boolean) =>
  page.getByRole("switch", { name: "Suggest Fact State changes", checked: enabled, disabled: false });
const changes = (page: Page) => page.getByRole("list", { name: "Proposed changes" });

async function closeFacts(page: Page) {
  const facts = page.getByRole("complementary", { name: "Facts" });
  await facts.getByRole("button", { name: "Close (Esc)" }).click();
  await facts.waitFor({ state: "detached" });
}

async function enable(page: Page) {
  await page.getByRole("button", { name: "Facts (f)" }).click();
  await toggle(page, false).click();
  await toggle(page, true).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("complementary", { name: "Facts" }).waitFor({ state: "detached" });
}

async function generateTake(page: Page) {
  await page.getByText("B1: the first take", { exact: false }).first().click();
  await page.getByRole("button", { name: "Continue" }).click();
  await changes(page).waitFor();
}

test("only Accept saves a state at the generated part, even after focus moves", async () => {
  const { page, storyId, api, requests, diagnostics } = await openFixture();
  await enable(page);
  await page.reload();
  await page.getByRole("heading", { name: "Forked Story" }).waitFor();
  await generateTake(page);
  expect(requests).toHaveLength(1);
  const before = await api.loadStory(storyId);
  const take = before.path.at(-1)!;
  expect(before.facts[0]!.states).toHaveLength(3);
  const list = changes(page);
  expect(await list.getByText("Residents", { exact: true }).isVisible()).toBeTrue();
  expect(await list.innerText()).toContain("Mira is at the gate.");
  expect(await list.innerText()).not.toContain("Mira is dead.");
  expect(await list.innerText()).toContain("Dry-run Fact State.");
  expect(await list.innerText()).toContain(take.text.split(". ")[0]!);
  if (process.env.AI_1667_WEB_UI_SCREENSHOTS) {
    await page.screenshot({ path: process.env.AI_1667_WEB_UI_SCREENSHOTS + "/fact-proposals.png" });
  }
  await page.getByText("A1: the opening part", { exact: false }).first().click();
  await list.getByRole("button", { name: "Accept" }).click();
  await list.waitFor({ state: "detached" });
  const saved = await api.loadStory(storyId);
  expect(saved.facts[0]!.states).toHaveLength(4);
  expect(saved.facts[0]!.states.at(-1)).toMatchObject({ anchorPartId: take.id, text: "Dry-run Fact State." });
  expect(saved.path.map((part) => part.text)).toEqual(before.path.map((part) => part.text));
  expect(diagnostics.consoleErrors).toEqual([]);
}, 60_000);

test("a conflict during the proposal request refreshes Facts without another utility request", async () => {
  const { page, storyId, api } = await openFixture();
  await enable(page);
  let requests = 0;
  await page.routeWebSocket(/\/bridge/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage(async (message) => {
      if (typeof message === "string" && message.includes('"suggestFactStates"') && ++requests === 1) {
        const story = await api.loadStory(storyId);
        await api.patchFact(storyId, story.facts[0]!.id, { name: "Lina" });
      }
      server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  await page.reload();
  await page.getByRole("heading", { name: "Forked Story" }).waitFor();
  await page.getByText("B1: the first take", { exact: false }).first().click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText(/Could not suggest Fact State changes/).first().waitFor();
  await page.getByRole("button", { name: "Facts (f)" }).click();
  await page.getByRole("list", { name: "Facts" }).getByText("Lina").first().waitFor();
  expect(requests).toBe(1);
  await closeFacts(page);
  await generateTake(page);
  expect(requests).toBe(2);
}, 60_000);

test("a proposal conflict does not let a pending Anchor move overwrite another writer's move", async () => {
  const { page, storyId, api } = await openFixture();
  await enable(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.routeWebSocket(/\/bridge/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage(async (message) => {
      if (typeof message === "string" && message.includes('"suggestFactStates"')) await held;
      server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  await page.reload();
  await page.getByText("B1: the first take", { exact: false }).first().click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText("No model is connected", { exact: false }).first().waitFor();
  await page.getByRole("button", { name: "Facts (f)" }).click();
  await page.getByText("Reading the new take…").first().waitFor();
  const story = await api.loadStory(storyId);
  const fact = story.facts[0]!;
  const state = fact.states.find((item) => item.anchorPartId === story.path[1]!.id)!;
  const facts = page.getByRole("complementary", { name: "Facts" });
  await facts.getByRole("list", { name: "Facts" }).getByRole("listitem").first().click();
  await page.getByText("No model is connected", { exact: false }).first().click();
  const editor = facts.getByRole("form");
  await editor.getByRole("button", { name: "Re-anchor here" }).click();
  await editor.getByText("Moves to part 3. Save to keep it.").waitFor();
  await api.patchFactState!(storyId, fact.id, state.id, { anchorPartId: story.path[0]!.id });
  release();
  await page.getByText(/Could not suggest Fact State changes/).first().waitFor();
  const save = editor.getByRole("button", { name: "Save" });
  await save.click();
  const anchor = async () => (await api.loadStory(storyId)).facts[0]!.states.find((item) => item.id === state.id)?.anchorPartId;
  await page.getByText(/Save again to overwrite/).first().waitFor();
  expect(await anchor()).toBe(story.path[0]!.id);
  await save.click();
  await editor.waitFor({ state: "detached" });
  expect(await anchor()).toBe(story.path.at(-1)!.id);
}, 60_000);

async function submitTwoDirections(page: Page) {
  await page.getByText("B1: the first take", { exact: false }).first().click();
  await page.keyboard.press("Shift+A");
  const dialog = page.getByRole("dialog", { name: "Suggested directions" });
  const choices = dialog.getByRole("checkbox");
  await choices.first().check();
  await choices.last().check();
  await dialog.getByRole("button", { name: "Continue · 2 takes" }).click();
}

test("the web advisor batch requests suggestions only for the final selected take", async () => {
  const { page, storyId, api, requests } = await openFixture();
  const before = await api.loadStory(storyId);
  await enable(page);
  await submitTwoDirections(page);
  await changes(page).waitFor();
  await page.getByRole("button", { name: "Continue", exact: true }).waitFor();
  const saved = await api.loadStory(storyId);
  expect(saved.nodes).toHaveLength(before.nodes.length + 2);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain(saved.path.at(-1)!.id);
  expect(await changes(page).getByRole("button", { name: "Accept" }).isEnabled()).toBeTrue();
}, 60_000);

test("a background advisor conflict reviews the completed sibling at the refreshed revision", async () => {
  const { page, storyId, api } = await openFixture();
  const other = await api.createStory("Road");
  await enable(page);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let attempts = 0;
  const requests: string[] = [];
  await page.routeWebSocket(/\/bridge/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage(async (message) => {
      if (typeof message === "string" && message.includes('"continueStory"') && ++attempts === 2) await held;
      if (typeof message === "string" && message.includes('"suggestFactStates"')) requests.push(message);
      server.send(message);
    });
    server.onMessage((message) => socket.send(message));
  });
  await page.reload();
  await submitTwoDirections(page);
  const deadline = Date.now() + 8_000;
  while (attempts < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(attempts).toBe(2);
  await goToStory(page, other.id, "Road");
  const first = (await api.loadStory(storyId)).path.at(-1)!;
  await api.renameStory(storyId, "Temporary");
  await api.renameStory(storyId, "Forked Story");
  release();
  await page.getByText(/Review 1 Fact State change in Facts for Forked Story/).first().waitFor();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toContain(first.id);
  expect(await page.getByRole("heading", { name: "Road" }).isVisible()).toBeTrue();
}, 60_000);

test("switching takes disables Accept and Reject never writes a state", async () => {
  const { page, storyId, api } = await openFixture();
  await enable(page);
  await generateTake(page);
  const before = await api.loadStory(storyId);
  await page.getByText("No model is connected", { exact: false }).first().click();
  await page.keyboard.press("ArrowLeft");
  await changes(page).getByText("Out of date").waitFor();
  expect(await changes(page).getByRole("button", { name: "Accept" }).isDisabled()).toBeTrue();
  await changes(page).getByRole("button", { name: "Reject" }).click();
  await changes(page).waitFor({ state: "detached" });
  expect((await api.loadStory(storyId)).facts).toEqual(before.facts);
}, 60_000);

test("renaming a Fact invalidates a proposal even when its state text is unchanged", async () => {
  const { page, storyId, api } = await openFixture();
  await enable(page);
  await generateTake(page);
  const facts = page.getByRole("complementary", { name: "Facts" });
  await facts.getByRole("list", { name: "Facts" }).getByRole("listitem").first().click();
  const editor = facts.getByRole("form");
  await editor.getByRole("textbox", { name: "Name" }).fill("Lina");
  await editor.getByRole("button", { name: "Save" }).click();
  await changes(page).getByText("Out of date").waitFor();
  expect(await changes(page).getByRole("button", { name: "Accept" }).isDisabled()).toBeTrue();
  expect((await api.loadStory(storyId)).facts[0]!.name).toBe("Lina");
}, 60_000);

test("Accept reloads a conflicting change from another window without saving a state", async () => {
  const { page, storyId, api } = await openFixture();
  await enable(page);
  await generateTake(page);
  const before = await api.loadStory(storyId);
  const fact = before.facts[0]!;
  await api.patchFact(storyId, fact.id, { name: "Lina" });
  const list = changes(page);
  await list.getByRole("button", { name: "Accept" }).click();
  await list.getByText("Out of date").waitFor();
  expect(await list.getByRole("button", { name: "Accept" }).isDisabled()).toBeTrue();
  const saved = (await api.loadStory(storyId)).facts[0]!;
  expect(saved.name).toBe("Lina");
  expect(saved.states).toEqual(fact.states);
}, 60_000);

test("stopping after prose arrives saves the partial take without a utility request", async () => {
  const { page, storyId, api, requests } = await openFixture(30);
  await enable(page);
  await page.getByText("B1: the first take", { exact: false }).first().click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator(".prose").filter({ hasText: "No model is connected" }).first().waitFor();
  await page.getByRole("button", { name: "Stop" }).click();
  await page.getByRole("button", { name: "Continue" }).waitFor();
  expect((await api.loadStory(storyId)).path.at(-1)!.text).toContain("No model is connected");
  await generateTake(page);
  expect(requests).toHaveLength(1);
}, 60_000);

test("the switch applies to only one story and can be turned off again", async () => {
  const { page, storyId, api, requests } = await openFixture();
  await enable(page);
  const other = await api.createStory("Other story");
  await api.createFact(other.id, { text: "A second Fact." });
  await goToStory(page, other.id, "Other story");
  await page.getByRole("button", { name: "Facts (f)" }).click();
  await toggle(page, false).waitFor();
  await closeFacts(page);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Stop" }).waitFor();
  await page.getByRole("button", { name: "Continue" }).waitFor();
  await goToStory(page, storyId, "Forked Story");
  await page.getByRole("button", { name: "Facts (f)" }).click();
  await toggle(page, true).click();
  await toggle(page, false).waitFor();
  await closeFacts(page);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Stop" }).waitFor();
  await page.getByRole("button", { name: "Continue" }).waitFor();
  await page.getByRole("button", { name: "Facts (f)" }).click();
  await toggle(page, false).waitFor();
  expect(requests).toHaveLength(0);
}, 60_000);

test("the terminal reads the web switch when the same local project reopens", async () => {
  const { page, storyId, project, web } = await openFixture();
  await enable(page);
  await page.close();
  web.child.kill("SIGINT");
  expect((await web.exit).code).toBe(0);

  const terminal = (directory: string, keys = "") => {
    const result = spawnSync(process.execPath, [
      STANDALONE_ENTRY, "--data", directory, "--story", storyId,
      "--render-once", "--size=96x24", "--keys", ":fact state suggestions\r" + keys
    ], { env: project.env, encoding: "utf8", timeout: 30_000 });
    expect(result.status).toBe(0);
    return result.stdout;
  };
  const alias = project.dataDir + "-alias";
  await symlink(project.dataDir, alias, "junction");
  expect(terminal(alias)).toContain("Fact State suggestions on");
  expect(terminal(alias, "s")).toContain("Fact State suggestions off");
  expect(terminal(project.dataDir)).toContain("Fact State suggestions off");
  expect(terminal(project.dataDir, "s")).toContain("Fact State suggestions on");
  const original = project.dataDir + "-original";
  await rename(project.dataDir, original);
  await cp(original, project.dataDir, { recursive: true });
  expect(terminal(project.dataDir)).toContain("Fact State suggestions off");
}, 60_000);
