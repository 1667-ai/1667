import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, Locator, Page } from "playwright-core";
import { createDurableMutationId } from "../../shared/durable-mutation-id.js";
import { applyBasicSettingsDraft } from "../../shared/settings-basic-draft.js";
import { cleanupWebProcesses, scratchProject, spawnWeb, type ReadyWeb } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  launchChrome,
  openInspectionApi,
  openTestPage
} from "./web-ui-fixture.js";

/**
 * The command palette (`:`), keys help (`?`) and notice log (`!`) in a real
 * browser (#409 step 10a). Locators use roles and accessible names.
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

/** Saves a screenshot as `web-<name>.png` into the directory named by
 * `AI_1667_WEB_UI_SCREENSHOTS`; does nothing when it is not set. */
async function screenshot(page: Page, name: string): Promise<void> {
  const dir = process.env.AI_1667_WEB_UI_SCREENSHOTS;
  if (dir === undefined) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${dir}/web-${name}.png` });
}

async function spawnPaletteWeb(): Promise<ReadyWeb> {
  const project = await scratchProject();
  return await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
}

/** A story `A → B` of plain human parts, opened on its page. */
async function openSeededStory(web: ReadyWeb, title: string, page?: Page): Promise<{ page: Page; storyId: string }> {
  const api = await openInspectionApi(web);
  const created = await api.createStory(title);
  const first = await api.createNode(created.id, { text: "A: the opening part.", parentId: null });
  await api.createNode(created.id, { text: "B: the last part.", parentId: first.path.at(-1)!.id });
  return { page: await openStory(web, created.id, title, page), storyId: created.id };
}

async function openStory(web: ReadyWeb, storyId: string, title: string, target?: Page): Promise<Page> {
  const page = target ?? await openTestPage(await sharedBrowser());
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();
  await page.evaluate((id) => { location.hash = `#/story/${id}`; }, storyId);
  await page.getByRole("heading", { name: title }).waitFor();
  return page;
}

const palette = (page: Page): Locator => page.getByRole("dialog", { name: "Command palette" });
const directionsToggle = (page: Page): Locator => page.getByRole("button", { name: "Show directions" });

/** The text of the part that holds keyboard focus, or `null`. */
async function focusedPartText(page: Page): Promise<string | null> {
  return await page.evaluate(() => document.activeElement?.closest(".part")?.textContent ?? null);
}

test("case 1: : then 'directions' lists toggle directions first; Enter toggles and the part keeps focus", async () => {
  const web = await spawnPaletteWeb();
  const { page } = await openSeededStory(web, "Palette Directions");
  await page.locator(".part").filter({ hasText: "B:" }).click();
  expect(await poll(async () => (await focusedPartText(page))?.includes("B:") === true)).toBeTrue();
  expect(await directionsToggle(page).getAttribute("aria-pressed")).toBe("false");

  await page.keyboard.press(":");
  await palette(page).waitFor();
  await page.keyboard.type("directions");
  const first = palette(page).getByRole("option").first();
  expect(await first.textContent()).toContain("toggle directions");
  expect(await first.getAttribute("aria-selected")).toBe("true");
  await screenshot(page, "10a-palette");
  await page.keyboard.press("Enter");

  await palette(page).waitFor({ state: "detached" });
  expect(await poll(async () => (await directionsToggle(page).getAttribute("aria-pressed")) === "true")).toBeTrue();
  expect((await focusedPartText(page))?.includes("B:")).toBeTrue();
});

test("Shift+A asks advisors and writes the selected takes as siblings at the focused part", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"],
    { ...project.env, AI_1667_DRY_RUN_WORD_DELAY_MS: "0" });
  const { page, storyId } = await openSeededStory(web, "The Watch");
  const api = await openInspectionApi(web);
  const before = await api.loadStory(storyId);
  const parent = before.path[0]!;
  await page.getByText(parent.text).click();
  await page.keyboard.press("Shift+A");
  const dialog = page.getByRole("dialog", { name: "Suggested directions" });
  const choices = dialog.getByRole("checkbox");
  await choices.first().waitFor();
  expect(await choices.count()).toBe(3);
  expect(await dialog.getByRole("button", { name: "Continue" }).isDisabled()).toBeTrue();
  await choices.first().check();
  await choices.last().check();
  const edit = "Reveal the lost watch.";
  const direction = dialog.getByRole("textbox", { name: "Direction 3" });
  await direction.fill(edit);
  await direction.press("Shift+A");
  expect(await direction.inputValue()).toBe(edit + "A");
  await direction.press("Backspace");
  await screenshot(page, "suggested-directions");
  await dialog.getByRole("button", { name: "Continue · 2 takes" }).click();
  await dialog.waitFor({ state: "detached" });
  expect(await poll(async () => (await api.loadStory(storyId)).nodes.length === 4)).toBeTrue();
  const saved = await api.loadStory(storyId);
  expect(saved.nodes.filter((part) => part.parentId === parent.id).length).toBe(3);
  expect(saved.path.at(-1)?.instruction).toBe(edit);
});

test("advisors keep a timeout visible and retry a local model that thinks before answering", async () => {
  let attempts = 0;
  const model = createServer(async (request, response) => {
    if (request.method !== "POST") return response.writeHead(404).end();
    let body = "";
    for await (const chunk of request) body += chunk;
    if (++attempts === 1) return; // Hold the headers until the client cancels.
    const { max_tokens } = JSON.parse(body) as { max_tokens: number };
    const thought = { delta: { reasoning_content: " draft" } };
    const answer = max_tokens > 300
      ? { delta: { content: "Hide the key.\nLight the lamp.\nOpen the gate." }, finish_reason: "stop" }
      : { delta: {}, finish_reason: "length" };
    const events = [...Array(Math.min(300, max_tokens)).fill(thought), answer];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(events.map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join("")
      + "data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  try {
    const web = await spawnPaletteWeb();
    const api = await openInspectionApi(web);
    const view = await api.getSettings();
    if (!view.editable) throw new Error("Expected editable settings.");
    const draft = applyBasicSettingsDraft(view.document, {
      ...view.effective, provider: "openai-compatible", baseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
      model: "local", apiKeyEnv: null, allowInsecureHttp: true, maxTokens: 1024
    });
    const profile = draft.profiles[draft.routing.default]!;
    const id = draft.models[profile.modelId]!.connectionId;
    const connection = draft.connections[id]!;
    const mutationId = createDurableMutationId();
    await api.saveSettings({
      mutationId, transportOperationId: `advisor-test:${mutationId}`, expectedStateGeneration: view.stateGeneration,
      document: { ...draft, connections: { ...draft.connections,
        [id]: { ...connection, timeouts: { ...connection.timeouts, responseHeaderMs: 500 } } } }
    });
    const { page, storyId } = await openSeededStory(web, "The Signal");
    const before = await api.loadStory(storyId);
    await page.getByText(before.path[0]!.text).click();
    await page.keyboard.press("Shift+A");
    const dialog = page.getByRole("dialog", { name: "Suggested directions" });
    await dialog.getByRole("alert").filter({ hasText: "Header timeout" }).waitFor({ timeout: 5000 });
    expect(attempts).toBe(1);
    await screenshot(page, "advisor-timeout");
    const retry = dialog.getByRole("button", { name: "Try again" });
    await retry.focus();
    await page.keyboard.press("Enter");
    await retry.waitFor({ state: "detached" });
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBeTrue();
    await page.keyboard.press("m");
    await dialog.getByRole("checkbox").first().waitFor({ timeout: 5000 });
    expect(new URL(page.url()).hash).toBe(`#/story/${storyId}`);
    expect(await dialog.getByRole("textbox").allTextContents()).toEqual(["Hide the key.", "Light the lamp.", "Open the gate."]);
    expect(attempts).toBe(2);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect((await api.loadStory(storyId)).aggregateVersion).toEqual(before.aggregateVersion);
  } finally {
    model.closeAllConnections();
    model.close();
  }
});

test("ask advisors uses the story descriptions and falls back to the saved defaults", async () => {
  const web = await spawnPaletteWeb();
  const page = await openTestPage(await sharedBrowser());
  // Returning from Settings reloads the story. Ask before that reload can
  // supply the revision that the save already returned.
  let holdReload = false;
  const pending: Array<() => void> = [];
  await page.routeWebSocket(/\/bridge/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (holdReload && typeof message === "string" && message.includes('"loadStory"')) {
        pending.push(() => server.send(message));
      } else server.send(message);
    });
  });
  await openSeededStory(web, "The Crossing", page);
  const defaults = "Pilot\nEngineer\nNavigator";
  const custom = "Diplomat\nDetective\nPoet";
  const view = page.getByRole("group", { name: "Settings view" });
  await page.keyboard.press(",");
  await page.getByLabel("Default advisors").fill(defaults);
  await page.keyboard.press("ControlOrMeta+s");
  await page.getByText("Settings saved", { exact: true }).waitFor();
  await view.getByRole("button", { name: "Advanced" }).click();
  for (const [descriptions, firstAdvisor] of [[custom, "Diplomat"], ["", "Pilot"]] as const) {
    const field = page.getByLabel("Story advisors", { exact: true });
    const save = page.getByRole("button", { name: "Save story advisors for this story" });
    await field.fill("Only one");
    expect(await save.isDisabled()).toBeTrue();
    await field.fill(descriptions);
    await save.click();
    await save.waitFor({ state: "detached" });
    holdReload = true;
    await page.keyboard.press("Escape");
    await page.getByRole("heading", { name: "The Crossing" }).waitFor();
    await page.keyboard.press(":");
    await palette(page).waitFor();
    await page.keyboard.type("ask advisors");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Suggested directions" });
    await dialog.getByRole("checkbox", { name: firstAdvisor }).waitFor();
    holdReload = false;
    for (const send of pending.splice(0)) send();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    if (descriptions) await page.keyboard.press(",");
  }
});

test("case 2: : inside the composer types a colon; Esc on the palette changes nothing", async () => {
  const web = await spawnPaletteWeb();
  const { page } = await openSeededStory(web, "Palette Composer");
  const composer = page.getByRole("textbox", { name: "What happens next?" });
  await composer.click();
  await page.keyboard.press(":");
  expect(await composer.inputValue()).toBe(":");
  await page.keyboard.press("Shift+A");
  expect(await composer.inputValue()).toBe(":A");
  expect(await palette(page).count()).toBe(0);
  await page.keyboard.press("Escape");
  expect(await poll(async () => (await focusedPartText(page)) !== null)).toBeTrue();

  await page.keyboard.press(":");
  await palette(page).waitFor();
  await page.keyboard.press("Escape");
  await palette(page).waitFor({ state: "detached" });
  expect(await directionsToggle(page).getAttribute("aria-pressed")).toBe("false");
  expect(await poll(async () => (await focusedPartText(page)) !== null)).toBeTrue();
  expect(await composer.inputValue()).toBe(":A");
});

test("case 3: ? lists Continue with Space, and no ⌃U, ⌃D or ⌃P; Esc closes it", async () => {
  const web = await spawnPaletteWeb();
  const { page } = await openSeededStory(web, "Palette Keys");
  await page.locator(".part").first().click();
  await page.keyboard.press("?");
  const keys = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await keys.waitFor();
  const row = keys.locator(".keys-row").filter({ hasText: "continue this part" });
  expect(await row.locator("dt").textContent()).toBe("space");
  const advisors = keys.locator(".keys-row").filter({ hasText: "ask advisors" });
  expect(await advisors.locator("dt").textContent()).toBe("a A");
  const text = ((await keys.textContent()) ?? "").toLowerCase();
  for (const chord of ["⌃u", "⌃d", "⌃p", "ctrl+u", "ctrl+d", "ctrl+p"]) expect(text).not.toContain(chord);
  expect(text).not.toContain("quit");
  await screenshot(page, "10a-keys");
  await page.keyboard.press("Escape");
  await keys.waitFor({ state: "detached" });
});

test("case 4: a refusal toast is later in ! with a time", async () => {
  const web = await spawnPaletteWeb();
  const api = await openInspectionApi(web);
  const created = await api.createStory("Palette Log");
  const page = await openStory(web, created.id, "Palette Log");

  await page.keyboard.press("m");
  const toast = page.locator(".toast").filter({ hasText: "Nothing to map yet." });
  await toast.waitFor();
  await toast.getByRole("button", { name: "Dismiss" }).click();
  await toast.waitFor({ state: "detached" });

  await page.keyboard.press("!");
  const log = page.getByRole("dialog", { name: "Notice log" });
  await log.waitFor();
  const row = log.getByRole("listitem").filter({ hasText: "Nothing to map yet." });
  expect(await row.count()).toBe(1);
  expect(await row.locator("time").textContent()).toMatch(/\d{1,2}:\d{2}/);
  await screenshot(page, "10a-log");
  await page.keyboard.press("Escape");
  await log.waitFor({ state: "detached" });
});

test("case 5: ! on the map route opens the log; Esc goes back to the map", async () => {
  const web = await spawnPaletteWeb();
  const { page, storyId } = await openSeededStory(web, "Palette Map");
  await page.locator(".part").first().waitFor();
  await page.keyboard.press("m");
  await page.getByRole("heading", { name: "Map" }).waitFor();

  await page.keyboard.press("!");
  const log = page.getByRole("dialog", { name: "Notice log" });
  await log.waitFor();
  await page.keyboard.press("Escape");
  await log.waitFor({ state: "detached" });
  expect(await page.evaluate(() => location.hash)).toBe(`#/story/${storyId}/map`);
  await page.getByRole("heading", { name: "Map" }).waitFor();
});

test("merge takes compares a chosen pair and creates a sibling with both sources", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"],
    { ...project.env, AI_1667_DRY_RUN_WORD_DELAY_MS: "0" });
  const api = await openInspectionApi(web);
  const title = "The Crossing";
  const { id } = await api.createStory(title);
  const takes = [];
  for (const text of ["He hid the key under the oar.", "She stayed on the pier.", "The boat returned empty."]) {
    takes.push((await api.createNode(id, { text, parentId: null })).path[0]!);
  }
  const page = await openStory(web, id, title);
  await page.getByText(takes[2]!.text, { exact: true }).click();
  await page.keyboard.press(":");
  await palette(page).waitFor();
  await page.keyboard.type("merge takes");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Merge takes" });
  const merge = dialog.getByRole("radio", { name: "Merge", exact: true });
  const synthesize = dialog.getByRole("radio", { name: "Synthesize", exact: true });
  await dialog.getByText(/You tell the model what to keep/).waitFor();
  await dialog.getByText(/The model chooses ideas from both takes/).waitFor();
  const a = dialog.getByRole("combobox", { name: "Take A" });
  const b = dialog.getByRole("combobox", { name: "Take B" });
  expect(await a.inputValue()).toBe(takes[2]!.id);
  await b.selectOption(takes[1]!.id);
  await a.selectOption(takes[0]!.id);
  await dialog.getByRole("button", { name: "Compare" }).click();
  await dialog.getByText("Tone", { exact: true }).waitFor();
  await dialog.getByText("Events", { exact: true }).waitFor();
  await dialog.getByText("Facts", { exact: true }).waitFor();
  expect((await api.loadStory(id)).nodes.length).toBe(3);
  const write = dialog.getByRole("button", { name: "Merge", exact: true });
  expect(await write.isDisabled()).toBeTrue();
  const instruction = "Use the opening from A and the ending from B.";
  await dialog.getByRole("textbox").fill(instruction);
  await screenshot(page, "merge-takes");
  await b.selectOption(takes[2]!.id);
  expect(await dialog.getByText("Tone", { exact: true }).count()).toBe(0);
  await synthesize.check();
  await dialog.getByText(/strong model/).waitFor();
  expect(await dialog.getByRole("textbox").count()).toBe(0);
  await merge.check();
  expect(await dialog.getByRole("textbox").inputValue()).toBe(instruction);
  await write.click();
  await dialog.waitFor({ state: "detached" });
  expect(await poll(async () => (await api.loadStory(id)).nodes.length === 4)).toBeTrue();
  const saved = (await api.loadStory(id)).path[0]!;
  expect(saved.instruction).toBe(instruction);
  const [record] = await api.getGenerationRecords(id, saved.id);
  const detail = await api.getGenerationRecord(id, saved.id, record!.id);
  const sources = detail.prompt.entries.flatMap((entry) => entry.source === "revisions" ? entry.parts : []);
  expect(sources.map((source) => source.nodeId)).toEqual([takes[0]!.id, takes[2]!.id]);
  await page.getByText(saved.text, { exact: true }).first().click();
  await page.keyboard.press("r");
  await page.getByText(/Choose Merge takes/).first().waitFor();
  expect((await api.loadStory(id)).nodes.length).toBe(4);
});
