import { afterEach, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright-core";
import { createServer } from "node:http";
import { sendSteps, setTokenRoute, step } from "../../test/token-continuation-fixture.js";
import { cleanupWebProcesses, scratchProject, spawnWeb, type ReadyWeb } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  collectPageDiagnostics,
  launchChrome,
  openInspectionApi,
  openTestPage,
  seedForkedStory,
  type ForkedStory
} from "./web-ui-fixture.js";

/**
 * The Fact consistency check in a real browser (#409 step 10h): the palette
 * commands, the confirmation, the run lock, and the panel's Findings view.
 * Every case checks the SAVED story through a second connection.
 */

let browser: Browser | null = null;
async function sharedBrowser(): Promise<Browser> {
  browser ??= await launchChrome();
  return browser;
}
afterAllHook(async () => {
  await browser?.close();
});

afterEach(async () => {
  await cleanupWebUiPages();
  await cleanupWebProcesses();
});

async function poll(check: () => Promise<boolean>, timeoutMs = 5_000): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (await check()) return true;
    if (Date.now() - start > timeoutMs) return await check();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function screenshot(page: Page, name: string): Promise<void> {
  const dir = process.env.AI_1667_WEB_UI_SCREENSHOTS;
  if (dir === undefined) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${dir}/web-${name}.png` });
}

async function spawnCheckWeb(): Promise<ReadyWeb> {
  const project = await scratchProject();
  return await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
}

type Api = Awaited<ReturnType<typeof openInspectionApi>>;

/** The forked story, with a story-wide Fact when `withFact` is true. */
async function seed(web: ReadyWeb, withFact: boolean): Promise<ForkedStory & { api: Api }> {
  const api = await openInspectionApi(web);
  const story = await seedForkedStory(api);
  if (withFact) await api.createFact(story.storyId, { name: "Mara", text: "Mara keeps the light." });
  return { ...story, api };
}

async function openStory(web: ReadyWeb, storyId: string, route: (page: Page) => Promise<void> = async () => {}): Promise<Page> {
  const page = await openTestPage(await sharedBrowser(), { viewport: { width: 1400, height: 900 } });
  await route(page);
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();
  await page.evaluate((id) => { location.hash = `#/story/${id}`; }, storyId);
  await page.getByRole("heading", { name: "Forked Story" }).waitFor();
  return page;
}

const part = (page: Page, text: string): Locator => page.locator(".part").filter({ hasText: text });
const palette = (page: Page): Locator => page.getByRole("dialog", { name: "Command palette" });
const findingsPanel = (page: Page): Locator => page.getByRole("complementary", { name: "Findings" });
const findingRows = (page: Page): Locator => findingsPanel(page).getByRole("list", { name: "Findings" }).getByRole("listitem");

async function runCommand(page: Page, query: string): Promise<void> {
  await part(page, "C1:").click();
  await page.keyboard.press(":");
  await palette(page).waitFor();
  await page.keyboard.type(query);
  await page.keyboard.press("Enter");
  await palette(page).waitFor({ state: "detached" });
}

interface HeldRequest {
  readonly answer: () => void;
  /** The backend closed the connection before the answer. */
  readonly dropped: () => boolean;
}

/** A loopback provider that holds each Fact check request, and writes prose at once. */
async function heldFactProvider(): Promise<{ baseUrl: string; held: HeldRequest[]; close: () => void }> {
  const held: HeldRequest[] = [];
  const server = createServer(async (request, response) => {
    if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const marker = /\[\[fact-consistency-complete-[a-f0-9]+\]\]/u.exec(body)?.[0];
    if (marker === undefined) {
      sendSteps(response, "The moon rose.", [step("The moon rose.", " A")]);
      return;
    }
    let dropped = false;
    response.on("close", () => { dropped = !response.writableEnded; });
    const answer = `NONE\n${marker}`;
    held.push({ answer: () => sendSteps(response, answer, [step(answer, " A")]), dropped: () => dropped });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a test port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`, held,
    close: () => { server.close(); server.closeAllConnections(); }
  };
}

test("case 1: the plan shows the part and request counts; Cancel runs nothing", async () => {
  const web = await spawnCheckWeb();
  const seeded = await seed(web, true);
  const page = await openStory(web, seeded.storyId);
  const diagnostics = await collectPageDiagnostics(page);

  await runCommand(page, "check chapter");
  const dialog = page.getByRole("dialog", { name: "Check chapter against Facts" });
  await dialog.waitFor();
  await dialog.getByText(/reads 3 parts and sends 3 requests/).waitFor();
  await screenshot(page, "10h-confirm");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });

  expect(await seeded.api.getFactConsistencyRun!(seeded.storyId)).toBeNull();
  expect(await findingsPanel(page).count()).toBe(0);
  expect(diagnostics.consoleErrors).toEqual([]);
  expect(diagnostics.cspViolations).toEqual([]);
}, 90_000);

test("case 2: Confirm runs the check; clicking a finding focuses its part", async () => {
  const web = await spawnCheckWeb();
  const seeded = await seed(web, true);
  const page = await openStory(web, seeded.storyId);

  await runCommand(page, "check story line");
  const dialog = page.getByRole("dialog", { name: "Check story line against Facts" });
  await dialog.getByRole("button", { name: "Check" }).click();
  await findingsPanel(page).waitFor();
  await findingRows(page).first().waitFor();
  expect(await findingRows(page).count()).toBe(3);
  const first = findingRows(page).first();
  expect(await first.textContent()).toContain("Mara");
  expect(await first.textContent()).toContain("A1: the opening part of the story");
  expect(await first.textContent()).toContain("Dry-run placeholder.");
  await screenshot(page, "10h-findings");

  const run = await seeded.api.getFactConsistencyRun!(seeded.storyId);
  expect(run?.scope).toBe("story-line");
  expect(run?.parts.flatMap((p) => p.findings)).toHaveLength(3);

  await first.click();
  expect(await poll(async () => (await part(page, "A1:").getAttribute("aria-current")) === "true")).toBeTrue();
  await findingRows(page).nth(1).click();
  expect(await poll(async () => (await part(page, "B1:").getAttribute("aria-current")) === "true")).toBeTrue();
}, 90_000);

test("case 3: after a reload, show Fact findings is under Suggested and opens the last run", async () => {
  const web = await spawnCheckWeb();
  const seeded = await seed(web, true);
  const first = await openStory(web, seeded.storyId);
  await runCommand(first, "check chapter");
  await first.getByRole("dialog", { name: "Check chapter against Facts" }).getByRole("button", { name: "Check" }).click();
  await findingRows(first).first().waitFor();

  const page = await openStory(web, seeded.storyId);
  expect(await findingsPanel(page).count()).toBe(0);
  await part(page, "C1:").click();
  await page.keyboard.press(":");
  await palette(page).waitFor();
  const suggested = palette(page).getByRole("group", { name: "Suggested" });
  const option = suggested.getByRole("option").first();
  expect(await option.textContent()).toContain("show Fact findings");
  await page.keyboard.press("Enter");
  await findingRows(page).first().waitFor();
  expect(await findingRows(page).count()).toBe(3);
}, 90_000);

test("case 4: a running check counts its requests, refuses Continue, and stops on Stop and on Esc", async () => {
  const provider = await heldFactProvider();
  try {
    const web = await spawnCheckWeb();
    const seeded = await seed(web, true);
    await setTokenRoute(seeded.api, provider.baseUrl);
    const page = await openStory(web, seeded.storyId);
    const startCheck = async (): Promise<void> => {
      await runCommand(page, "check chapter");
      await page.getByRole("dialog", { name: "Check chapter against Facts" }).getByRole("button", { name: "Check" }).click();
    };

    await startCheck();
    await page.getByText("Checking Facts… 0 of 3 requests").waitFor();
    expect(await poll(async () => provider.held.length === 3)).toBeTrue();
    await part(page, "C1:").click();
    await page.keyboard.press("Space");
    await page.getByText("Checking Facts… Esc stops it first.").first().waitFor();

    provider.held[0]!.answer();
    await page.getByText("Checking Facts… 1 of 3 requests").waitFor();
    await screenshot(page, "10h-running");
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByText("Fact check stopped.").first().waitFor();
    expect(await poll(async () => provider.held.filter((request) => request.dropped()).length === 2)).toBeTrue();
    expect(await seeded.api.getFactConsistencyRun!(seeded.storyId)).toBeNull();
    expect(await findingsPanel(page).count()).toBe(0);

    // The stopped check holds nothing: the story takes new prose.
    await part(page, "C1:").click();
    await page.keyboard.press("Space");
    await part(page, "The moon rose.").waitFor();
    expect(await poll(async () => (await seeded.api.loadStory(seeded.storyId)).path.at(-1)!.text.endsWith("The moon rose."))).toBeTrue();

    // Esc stops it from the Library, where the bar names the story.
    await page.getByRole("button", { name: "Continue", exact: true }).waitFor();
    await startCheck();
    await page.evaluate(() => { location.hash = "#/"; });
    await page.getByText("Checking Facts in Forked Story… 0 of 3 requests").waitFor();
    await screenshot(page, "10h-running-library");
    await page.keyboard.press("Escape");
    await page.getByText("Checking Facts in Forked Story").waitFor({ state: "detached" });
    expect(await poll(async () => provider.held.slice(3).every((request) => request.dropped()))).toBeTrue();
    expect(await seeded.api.getFactConsistencyRun!(seeded.storyId)).toBeNull();
  } finally {
    provider.close();
  }
}, 90_000);

test("case 5: a story with no Facts does not offer the check commands", async () => {
  const web = await spawnCheckWeb();
  const seeded = await seed(web, false);
  const page = await openStory(web, seeded.storyId);

  await part(page, "C1:").click();
  await page.keyboard.press(":");
  await palette(page).waitFor();
  await page.keyboard.type("against Facts");
  expect(await palette(page).getByRole("option").count()).toBe(0);
  await page.keyboard.press("Escape");
  await palette(page).waitFor({ state: "detached" });

  await seeded.api.createFact(seeded.storyId, { name: "Mara", text: "Mara keeps the light." });
  await page.reload();
  await page.getByRole("heading", { name: "Forked Story" }).waitFor();
  await part(page, "C1:").click();
  await page.keyboard.press(":");
  await palette(page).waitFor();
  await page.keyboard.type("against Facts");
  expect(await palette(page).getByRole("option").count()).toBe(2);
}, 90_000);

test("case 6: a finding whose part was deleted shows as out of date and Findings does not crash", async () => {
  const web = await spawnCheckWeb();
  const seeded = await seed(web, true);
  const first = await openStory(web, seeded.storyId);
  await runCommand(first, "check story line");
  await first.getByRole("dialog", { name: "Check story line against Facts" }).getByRole("button", { name: "Check" }).click();
  await findingRows(first).first().waitFor();

  await seeded.api.loadStory(seeded.storyId);
  await seeded.api.deleteNode(seeded.storyId, seeded.c1, 1);
  const page = await openStory(web, seeded.storyId);
  const diagnostics = await collectPageDiagnostics(page);
  await part(page, "B1:").click();
  await page.keyboard.press(":");
  await palette(page).waitFor();
  await page.keyboard.type("show Fact findings");
  await page.keyboard.press("Enter");
  await findingRows(page).first().waitFor();
  expect(await findingRows(page).count()).toBe(3);
  expect(await findingsPanel(page).getByText("Out of date").count()).toBe(1);
  expect(diagnostics.consoleErrors).toEqual([]);
}, 90_000);

test("a changed Fact finds other lines and rewrites a selected part as a sibling take", async () => {
  const web = await spawnCheckWeb();
  const { api, storyId, a1, c2, b2 } = await seed(web, false);
  await api.createFact(storyId, { name: "part", text: "The part is lost.", anchorPartId: a1 });
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let releaseCheck: () => void = () => {};
  const checking = new Promise<void>(resolve => { releaseCheck = resolve; });
  let holdCheck = false;
  const page = await openStory(web, storyId, async target => {
    await target.routeWebSocket(/\/bridge/, ws => {
      const server = ws.connectToServer();
      ws.onMessage(message => {
        if (typeof message === "string" && message.includes('"rewriteNode"')) {
          void held.then(() => server.send(message));
        } else if (holdCheck && typeof message === "string" && message.includes('"factDependencies"')) {
          void checking.then(() => server.send(message));
        } else server.send(message);
      });
      server.onMessage(message => ws.send(message));
    });
  });
  await part(page, "C1:").click();
  await page.keyboard.press("f");
  const facts = page.getByRole("complementary", { name: "Facts" });
  await facts.getByRole("list", { name: "Facts" }).getByRole("listitem").first().click();
  await facts.getByRole("textbox", { name: "Text" }).fill("The part is safe.");
  await facts.getByRole("button", { name: "Save" }).click();
  await facts.getByRole("button", { name: "Find dependent parts" }).focus();
  await page.keyboard.down("Enter");
  const dialog = page.getByRole("dialog", { name: "Find dependent parts" });
  await dialog.getByText(/3 matching parts.*1 model request/).waitFor();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  expect(await dialog.getByRole("button", { name: "Check" }).isEnabled()).toBeTrue();
  const current = await api.loadStory(storyId);
  await api.patchFact(storyId, current.facts[0]!.id, { name: "Part" });
  await dialog.getByRole("button", { name: "Check" }).click();
  await dialog.waitFor({ state: "hidden" });
  await facts.getByRole("button", { name: "Find dependent parts" }).click();
  await dialog.getByText("Part", { exact: true }).waitFor();
  await dialog.getByText(/3 matching parts.*1 model request/).waitFor();
  holdCheck = true;
  await dialog.getByRole("button", { name: "Check" }).press("Enter");
  await dialog.getByText("Checking parts across all story lines…").waitFor();
  expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBeTrue();
  await page.keyboard.press("Space");
  releaseCheck();
  const target = findingRows(page).filter({ hasText: "C2: the part that follows B2." });
  await target.getByRole("button", { name: "Open story line" }).focus();
  await page.keyboard.down("Enter");
  await part(page, "C2:").waitFor();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await screenshot(page, "dependent-parts");
  await target.getByRole("button", { name: "Rewrite as new take" }).focus();
  await page.keyboard.press("ArrowUp");
  expect(await findingsPanel(page).evaluate(panel => panel === document.activeElement)).toBeTrue();
  const earlier = findingRows(page).filter({ hasText: "B2: a second take" });
  await earlier.getByRole("button", { name: "Rewrite as new take" }).click();
  await page.getByRole("article", { name: "Part 2, writing" }).waitFor();
  expect(await part(page, "C2:").count()).toBe(0);
  expect(await part(page, "A1:").count()).toBe(1);
  release();
  expect(await poll(async () => (await api.loadStory(storyId)).nodes.length === 7, 10000)).toBeTrue();
  const saved = await api.loadStory(storyId);
  expect(saved.nodes.find(node => node.id === c2)?.preview).toBe("C2: the part that follows B2.");
  expect(saved.nodes.find(node => node.id === b2)?.preview).toBe("B2: a second take of the same part as B1.");
  expect(saved.path.at(-1)?.parentId).toBe(a1);
  expect(saved.path.at(-1)?.id).not.toBe(b2);
  expect(await api.getFactConsistencyRun!(storyId)).toBeNull();
}, 60_000);
