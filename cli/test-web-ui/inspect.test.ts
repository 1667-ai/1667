import { afterEach, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright-core";
import { createDurableMutationId } from "../../shared/durable-mutation-id.js";
import type { StoryApi } from "../../client/api.js";
import { DRY_RUN_WORD_DELAY_VARIABLE } from "../../server/providers.js";
import { ownedLoopbackHttpSupported } from "../../server/provider-fetch.js";
import { setTokenRoute, tokenProvider } from "../../test/token-continuation-fixture.js";
import { cleanupWebProcesses, scratchProject, spawnWeb, type ReadyWeb } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  collectPageDiagnostics,
  launchChrome,
  openInspectionApi,
  openTestPage
} from "./web-ui-fixture.js";

/**
 * The inspector pages in a real browser (#409 step 10g): the next request,
 * generation records, token probabilities and a take's stored thought. They
 * run on the dry-run provider, which makes up reasoning and probabilities.
 * Locators use roles and accessible names.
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

async function poll(check: () => Promise<boolean>, timeoutMs = 8_000): Promise<boolean> {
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

/** `wordDelayMs` paces the dry-run stream; a slow one leaves time to read a
 * thought while it streams. */
async function spawnInspectWeb(wordDelayMs = 2): Promise<ReadyWeb> {
  const project = await scratchProject();
  return await spawnWeb(
    ["--data", project.dataDir, "--port", "0", "--no-open"],
    { ...project.env, [DRY_RUN_WORD_DELAY_VARIABLE]: String(wordDelayMs) }
  );
}

/** Asks the dry-run route for `count` alternatives per token. */
async function setAlternatives(api: StoryApi, count: number): Promise<void> {
  const view = await api.getSettings();
  if (view.dataFormat !== 2 || !view.editable) throw new Error("expected an editable settings view");
  const document = view.document;
  const id = document.routing.default;
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    transportOperationId: `inspect-test:${mutationId}`,
    mutationId,
    expectedStateGeneration: view.stateGeneration,
    document: { ...document, profiles: { ...document.profiles, [id]: { ...document.profiles[id]!, tokenProbabilities: count } } }
  });
}

async function seedStory(api: StoryApi, title: string): Promise<string> {
  const created = await api.createStory(title);
  const first = await api.createNode(created.id, { text: "The tide came in over the black rocks.", parentId: null });
  await api.createNode(created.id, { text: "Mara climbed the lighthouse stairs.", parentId: first.path.at(-1)!.id });
  return created.id;
}

async function openStory(web: ReadyWeb, storyId: string, title: string): Promise<Page> {
  const page = await openTestPage(await sharedBrowser(), { viewport: { width: 1400, height: 900 } });
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();
  await page.evaluate((id) => { location.hash = `#/story/${id}`; }, storyId);
  await page.getByRole("heading", { name: title, level: 1 }).waitFor();
  return page;
}

const part = (page: Page, text: string): Locator => page.locator(".part").filter({ hasText: text });
const hash = (page: Page): Promise<string> => page.evaluate(() => location.hash);
const focusedPartText = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.activeElement?.closest(".part")?.textContent ?? null);

/** Writes one more part with the Continue button and waits for it to land. */
async function continueOnce(page: Page, parts: number): Promise<void> {
  // A typed direction opens a new take, so the part count grows.
  await page.getByRole("textbox", { name: "What happens next?" }).fill("Go on.");
  await page.getByRole("button", { name: "Continue" }).click();
  expect(await poll(async () => (await page.locator(".part").count()) === parts && (await page.getByRole("button", { name: "Continue" }).count()) === 1, 20_000)).toBeTrue();
}

test("case 1: the palette opens the next request with the Author's Note at its depth; Esc and Back return to the story with focus kept", async () => {
  const web = await spawnInspectWeb();
  const api = await openInspectionApi(web);
  const storyId = await seedStory(api, "Request Story");
  await api.setAuthorsNote(storyId, "Keep the tide in view.", 2);
  const page = await openStory(web, storyId, "Request Story");
  const diagnostics = await collectPageDiagnostics(page);
  await part(page, "black rocks").click();
  expect(await poll(async () => (await focusedPartText(page))?.includes("black rocks") === true)).toBeTrue();

  await page.keyboard.press(":");
  await page.getByRole("dialog", { name: "Command palette" }).waitFor();
  await page.keyboard.type("next request");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Next request", level: 1 }).waitFor();
  expect(await hash(page)).toBe(`#/story/${storyId}/request`);
  const messages = page.getByRole("list", { name: "Next request messages" }).getByRole("listitem");
  expect(await messages.count()).toBeGreaterThanOrEqual(4);
  const note = messages.filter({ hasText: "authors note" });
  expect(await note.count()).toBe(1);
  expect(await note.textContent()).toContain("depth 1");
  expect(await note.textContent()).toContain("Keep the tide in view.");
  await screenshot(page, "10g-request");

  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Request Story", level: 1 }).waitFor();
  expect(await poll(async () => (await focusedPartText(page))?.includes("black rocks") === true)).toBeTrue();

  // The meter's button opens it too; Back returns.
  await page.getByRole("button", { name: /next request/i }).click();
  await page.getByRole("button", { name: "View next request" }).click();
  await page.getByRole("heading", { name: "Next request", level: 1 }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Request Story", level: 1 }).waitFor();
  expect(await poll(async () => (await focusedPartText(page))?.includes("black rocks") === true)).toBeTrue();
  expect(diagnostics.consoleErrors).toEqual([]);
  expect(diagnostics.cspViolations).toEqual([]);
}, 90_000);

test("case 2: after a Continue, h lists one record and opening it shows the prompt entries and the output", async () => {
  const web = await spawnInspectWeb();
  const api = await openInspectionApi(web);
  const storyId = await seedStory(api, "Record Story");
  const page = await openStory(web, storyId, "Record Story");
  await part(page, "lighthouse stairs").click();
  await continueOnce(page, 3);
  expect(await poll(async () => (await focusedPartText(page))?.includes("dry-run") === true)).toBeTrue();

  await page.keyboard.press("h");
  await page.getByRole("heading", { name: "Generation records", level: 1 }).waitFor();
  expect(await hash(page)).toContain(`#/story/${storyId}/records/`);
  await page.getByRole("list", { name: "Events" }).getByRole("listitem").first().waitFor();
  expect(await page.getByRole("list", { name: "Events" }).getByRole("listitem").count()).toBe(1);
  const entries = page.getByRole("list", { name: "Prompt entries" }).getByRole("listitem");
  await entries.first().waitFor();
  expect(await entries.count()).toBeGreaterThanOrEqual(3);
  await screenshot(page, "10g-records");
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Record Story", level: 1 }).waitFor();
}, 90_000);

test("case 3: with 5 alternatives, l shows the token; the arrows move tokens and alternatives; Tab goes to the next part", async () => {
  const web = await spawnInspectWeb();
  const api = await openInspectionApi(web);
  await setAlternatives(api, 5);
  const storyId = await seedStory(api, "Probability Story");
  const page = await openStory(web, storyId, "Probability Story");
  await part(page, "lighthouse stairs").click();
  await continueOnce(page, 3);
  await continueOnce(page, 4);
  await part(page, "dry-run").first().click();
  expect(await poll(async () => (await focusedPartText(page))?.includes("dry-run") === true)).toBeTrue();

  await page.keyboard.press("l");
  await page.getByRole("heading", { name: "Token probabilities", level: 1 }).waitFor();
  const first = (await hash(page));
  const alternatives = page.getByRole("region", { name: /Alternatives for token 1 of/ });
  await alternatives.waitFor();
  expect(await alternatives.getByRole("listitem").first().textContent()).toMatch(/\d+(\.\d+)?%/);
  await screenshot(page, "10g-probs");

  await page.keyboard.press("ArrowRight");
  await page.getByRole("region", { name: /Alternatives for token 2 of/ }).waitFor();
  await page.keyboard.press("ArrowDown");
  const rows = page.getByRole("region", { name: /Alternatives for token 2 of/ }).getByRole("listitem");
  expect(await rows.nth(1).getAttribute("aria-current")).toBe("true");

  await page.keyboard.press("Tab");
  expect(await poll(async () => (await hash(page)) !== first)).toBeTrue();
  await page.getByRole("region", { name: /Alternatives for token 1 of/ }).waitFor();
  // At the last part Tab is the browser's: it reaches a control on the page.
  const last = await hash(page);
  await page.keyboard.press("Tab");
  expect(await hash(page)).toBe(last);
  expect(await poll(async () => await page.evaluate(() => document.activeElement !== document.body && document.activeElement?.closest(".story-inspect") !== null))).toBeTrue();
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Probability Story", level: 1 }).waitFor();
}, 120_000);

test("choosing an alternative opens a sibling and keeps the original line available", async () => {
  if (!ownedLoopbackHttpSupported()) return;
  const provider = await tokenProvider();
  try {
    const web = await spawnInspectWeb();
    const api = await openInspectionApi(web);
    await setTokenRoute(api, provider.baseUrl);
    const storyId = await seedStory(api, "Two skies");
    const page = await openStory(web, storyId, "Two skies");
    await continueOnce(page, 3);
    const original = (await api.loadStory(storyId)).path.at(-1)!;
    expect(original.text).toBe("The moon rose.");
    await part(page, "The moon rose.").click();
    await page.keyboard.press("l");
    const create = page.getByRole("button", { name: "Continue as new take" });
    await create.waitFor();
    expect(await create.isDisabled()).toBeTrue();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("region", { name: "Alternatives for token 2 of 3" }).waitFor();
    await page.getByText("sun", { exact: true }).click();
    if (process.env.AI_1667_WEB_UI_SCREENSHOTS) await screenshot(page, "alternative-token");
    await create.click();
    await part(page, "The sun set.").waitFor();
    await page.getByRole("button", { name: "Continue", exact: true }).waitFor();
    const sibling = (await api.loadStory(storyId)).path.at(-1)!;
    expect(sibling.id).not.toBe(original.id);
    expect(sibling.parentId).toBe(original.parentId);
    expect(sibling.text).toBe("The sun set.");
    expect(provider.prompts[1]!.at(-1)).toEqual({ role: "assistant", content: "The sun" });
    await part(page, "The sun set.").click();
    await page.keyboard.press("ArrowLeft");
    await part(page, "The moon rose.").waitFor();
    expect((await api.loadStory(storyId)).path.at(-1)!.id).toBe(original.id);
    await setTokenRoute(api, provider.baseUrl, "openai");
    await part(page, "The moon rose.").click();
    await page.keyboard.press("l");
    await page.getByText(/OpenAI does not support assistant prefill/).waitFor();
    expect(await create.isDisabled()).toBeTrue();
  } finally {
    provider.close();
  }
}, 60_000);

test("case 4: l and h on a part you wrote say there is nothing to show", async () => {
  const web = await spawnInspectWeb();
  const api = await openInspectionApi(web);
  const storyId = await seedStory(api, "Human Story");
  const page = await openStory(web, storyId, "Human Story");
  await part(page, "black rocks").click();

  await page.keyboard.press("l");
  await page.getByRole("heading", { name: "Token probabilities", level: 1 }).waitFor();
  await page.getByText(/Set alt count/).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Human Story", level: 1 }).waitFor();

  await page.keyboard.press("h");
  await page.getByRole("heading", { name: "Generation records", level: 1 }).waitFor();
  await page.getByText("This take has no generation records.").waitFor();
}, 60_000);

test("case 5: h on a map row opens the records of that take, and Back returns to the map", async () => {
  const web = await spawnInspectWeb();
  const api = await openInspectionApi(web);
  const storyId = await seedStory(api, "Map Records");
  const page = await openStory(web, storyId, "Map Records");
  await part(page, "lighthouse stairs").click();
  await continueOnce(page, 3);

  // Exact: the story title also contains "Map", and keys are held until the map loads.
  await page.keyboard.press("m");
  await page.getByRole("heading", { name: "Map", exact: true, level: 1 }).waitFor();
  await page.keyboard.press("h");
  await page.getByRole("heading", { name: "Generation records", level: 1 }).waitFor();
  await page.getByRole("list", { name: "Events" }).getByRole("listitem").first().waitFor();
  expect(await page.getByRole("list", { name: "Events" }).getByRole("listitem").count()).toBe(1);
  await page.goBack();
  await page.getByRole("heading", { name: "Map", exact: true, level: 1 }).waitFor();
  expect(await hash(page)).toBe(`#/story/${storyId}/map`);
}, 90_000);

test("case 6: T follows the thought while it streams; the landed take folds it, and T shows the stored one", async () => {
  const web = await spawnInspectWeb(120);
  const api = await openInspectionApi(web);
  const storyId = await seedStory(api, "Mind Story");
  const page = await openStory(web, storyId, "Mind Story");
  await part(page, "lighthouse stairs").click();
  await page.getByRole("textbox", { name: "What happens next?" }).fill("Go on.");
  await page.getByRole("button", { name: "Continue" }).click();

  // The thought shows while it streams: folded first, then open with T.
  const streaming = page.locator(".part-streaming");
  const liveToggle = streaming.getByRole("button", { name: /^Thought/ });
  await liveToggle.waitFor();
  expect(await liveToggle.getAttribute("aria-expanded")).toBe("false");
  expect(await liveToggle.textContent()).toContain("…");
  await page.keyboard.press("Shift+T");
  const liveThought = streaming.getByRole("region", { name: "Thought" });
  await liveThought.waitFor();
  const firstRead = (await liveThought.textContent()) ?? "";
  expect(await poll(async () => ((await liveThought.textContent()) ?? "").length > firstRead.length, 10_000)).toBeTrue();
  expect(await liveToggle.textContent()).toMatch(/^Thought · \d+/);
  await screenshot(page, "10g-thought-live");

  // The landed take folds its thought, as the TUI does. T shows the stored one.
  expect(await poll(async () => (await page.locator(".part").count()) === 3 && (await page.getByRole("button", { name: "Continue" }).count()) === 1, 30_000)).toBeTrue();
  const landedToggle = page.locator(".part").last().getByRole("button", { name: /^Thought/ });
  await landedToggle.waitFor();
  expect(await landedToggle.getAttribute("aria-expanded")).toBe("false");
  const thought = page.locator(".part").last().getByRole("region", { name: "Thought" });
  expect(await thought.count()).toBe(0);
  await page.keyboard.press("Shift+T");
  const leafId = (await api.loadStory(storyId)).path.at(-1)!.id;
  const landed = (await api.getReasoning(storyId, leafId)).text;
  await thought.filter({ hasText: landed.slice(0, 20) }).waitFor();
  expect((await thought.textContent())?.trim()).toBe(landed.trim());
  await screenshot(page, "10g-thought");

  // An append keeps the part's open block: the new thought streams into it,
  // then the stored one shows.
  const leafText = (): Promise<string> => page.locator(".part").last().locator(".prose").innerText();
  const before = await leafText();
  await page.getByRole("button", { name: "Continue" }).click();
  expect(await poll(async () => ((await page.locator(".part").last().getByRole("button", { name: /^Thought/ }).textContent()) ?? "").includes("…"), 10_000)).toBeTrue();
  // T acts on the focused part: with focus on an earlier part, the live
  // thought stays open.
  await page.keyboard.press("ArrowUp");
  // `Shift+T` acts on the focused part, so wait for the focus to leave the
  // last one before sending it.
  expect(await poll(async () => (await page.locator(".part").last().getAttribute("aria-current")) !== "true")).toBeTrue();
  await page.keyboard.press("Shift+T");
  await page.getByText("no thought on this take").waitFor();
  expect(await thought.count()).toBe(1);
  await page.keyboard.press("ArrowDown");
  expect(await poll(async () => (await leafText()).length > before.length, 30_000)).toBeTrue();
  expect(await poll(async () => (await page.getByRole("button", { name: "Continue" }).count()) === 1, 30_000)).toBeTrue();
  const stored = (await api.getReasoning(storyId, leafId)).text;
  await thought.filter({ hasText: stored.slice(0, 20) }).waitFor();
  expect((await thought.textContent())?.trim()).toBe(stored.trim());
  await page.keyboard.press("Shift+T");
  await thought.waitFor({ state: "detached" });
}, 120_000);
