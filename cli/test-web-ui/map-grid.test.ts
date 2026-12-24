import { afterEach, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright-core";
import type { StoryApi } from "../../client/api.js";
import { cleanupWebProcesses, retryOnBusy, scratchProject, spawnWeb, type ReadyWeb } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  launchChrome,
  openInspectionApi,
  openTestPage,
  seedForkedStory
} from "./web-ui-fixture.js";
import { seedLargeStory } from "./map-fixture.js";

/**
 * The map's grid view (issue #534) in a real browser: the fourth view of the
 * map, tiles placed by what their words are about, group chips, a filter, the
 * overview canvas and the Web Worker that makes the layout. Locators use roles
 * and accessible names. Positions are never asserted: only what a writer sees.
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

async function poll(check: () => Promise<boolean>, timeoutMs = 10_000): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    if (await check()) return true;
    if (Date.now() - start > timeoutMs) return await check();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function waitForHash(page: Page, pattern: RegExp): Promise<void> {
  expect(await poll(async () => pattern.test(await page.evaluate(() => location.hash)))).toBeTrue();
}

async function waitForCount(locator: Locator, count: number): Promise<void> {
  expect(await poll(async () => (await locator.count()) === count)).toBeTrue();
}

async function pressedView(page: Page): Promise<string> {
  for (const name of ["Path", "Tree", "Mass", "Grid"]) {
    if ((await page.getByRole("button", { name, exact: true }).getAttribute("aria-pressed")) === "true") return name;
  }
  return "";
}

async function waitForView(page: Page, name: string): Promise<void> {
  expect(await poll(async () => (await pressedView(page)) === name)).toBeTrue();
}

/** Saves a screenshot when `AI_1667_MAP_SHOTS` names a directory. */
async function shot(page: Page, name: string): Promise<void> {
  const directory = process.env.AI_1667_MAP_SHOTS;
  if (directory === undefined || directory === "") return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${directory}/web-grid-${name}.png` });
}

async function openStoryPage(page: Page, web: ReadyWeb, storyId: string): Promise<void> {
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();
  await page.evaluate((id) => { location.hash = `#/story/${id}`; }, storyId);
  await page.locator(".part").first().waitFor();
}

/** Opens the map with `m` and walks the cycle to the grid. */
async function openGrid(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Map (m)" }).waitFor();
  await page.keyboard.press("m");
  await waitForHash(page, /\/map$/);
  await page.getByRole("listbox", { name: "Story map" }).waitFor();
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("m");
  await waitForView(page, "Grid");
}

const grid = (page: Page): Locator => page.getByRole("listbox", { name: "Story grid" });
const tiles = (page: Page): Locator => grid(page).getByRole("option");
const selectedTile = (page: Page): Locator => grid(page).locator('[role="option"][aria-selected="true"]');
const dimmedTiles = (page: Page): Locator => grid(page).locator('[role="option"][data-dimmed="true"]');

// ---- a story of three clear topics ----

const TOPICS = [
  { mark: "h", nouns: ["harbour", "tide", "ship", "dock", "mast", "anchor", "wharf", "gull"], verbs: ["sailed", "moored", "drifted"] },
  { mark: "o", nouns: ["orchard", "apple", "cider", "bough", "ladder", "basket", "blossom", "press"], verbs: ["ripened", "fell", "bloomed"] },
  { mark: "t", nouns: ["telescope", "comet", "lens", "orbit", "nebula", "dome", "eclipse", "star"], verbs: ["glowed", "crossed", "rose"] }
] as const;
const PARTS_PER_TOPIC = 20;

/** Parts on one topic share its words; a mark such as `h07` finds a part. */
function topicText(topic: number, index: number): string {
  const { mark, nouns, verbs } = TOPICS[topic]!;
  const word = (offset: number): string => nouns[(index * offset + offset) % nouns.length]!;
  return `${mark}${String(index).padStart(2, "0")} The ${word(1)} and the ${word(3)} ${verbs[index % verbs.length]!} beside the ${word(5)} and the ${word(7)}.`;
}

interface TopicStory {
  readonly storyId: string;
  readonly total: number;
  /** The first part of each topic's chain, and each chain's parts, by mark. */
  readonly ids: ReadonlyMap<string, string>;
}

/** Topic 0 is the reading line; topics 1 and 2 are lines forked from it.
 * Three near-equal sibling takes sit beside part h05. Three keyed Facts name
 * the topics. */
async function seedTopicStory(api: StoryApi): Promise<TopicStory> {
  const created = await api.createStory("Three Topics");
  const storyId = created.id;
  const ids = new Map<string, string>();
  const add = async (parentId: string | null, text: string): Promise<string> => {
    const payload = await retryOnBusy(() => api.createNode(storyId, { text, parentId }));
    const mark = text.slice(0, 3);
    const id = payload.nodes.find((node) => node.parentId === parentId && node.preview.startsWith(mark))!.id;
    ids.set(mark, id);
    return id;
  };
  let parent: string | null = null;
  for (let index = 0; index < PARTS_PER_TOPIC; index += 1) parent = await add(parent, topicText(0, index));
  const trunk = (index: number): string => ids.get(`h${String(index).padStart(2, "0")}`)!;
  for (const [topic, forkAt] of [[1, 3], [2, 8]] as const) {
    let chain: string | null = trunk(forkAt);
    for (let index = 0; index < PARTS_PER_TOPIC; index += 1) chain = await add(chain, topicText(topic, index));
  }
  const near = topicText(0, 5);
  for (const copy of ["x1", "x2", "x3"]) {
    await add(trunk(4), `${copy}${near.slice(3)}`);
  }
  for (const [name, keys] of [
    ["Harbour", ["harbour", "tide", "ship"]],
    ["Orchard", ["orchard", "apple", "cider"]],
    ["Observatory", ["telescope", "comet", "nebula"]]
  ] as const) {
    await api.createFact(storyId, { name, activation: "keyed", keys: [...keys], text: `${name} is part of this story.` });
  }
  await api.switchLine(storyId, trunk(PARTS_PER_TOPIC - 1));
  return { storyId, total: (await api.loadStory(storyId)).nodes.length, ids };
}

test("case 1: the grid shows a tile for each part, group chips dim the rest, the filter works, "
  + "arrows move the cursor, l opens the path view and Enter switches the line", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const api = await openInspectionApi(web);
  const seeded = await seedTopicStory(api);
  const page = await openTestPage(await sharedBrowser());
  const requested: string[] = [];
  page.on("request", (request) => requested.push(new URL(request.url()).pathname));
  await openStoryPage(page, web, seeded.storyId);

  // The worker's script is not part of the first load nor of the other views.
  await page.getByRole("button", { name: "Map (m)" }).waitFor();
  await page.keyboard.press("m");
  await page.getByRole("listbox", { name: "Story map" }).waitFor();
  expect(requested.some((path) => path.includes("grid-worker"))).toBeFalse();
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("m");
  await waitForView(page, "Grid");
  expect(await poll(async () => requested.some((path) => /\/assets\/grid-worker-.*\.js$/.test(path)))).toBeTrue();
  await waitForCount(tiles(page), seeded.total);
  await grid(page).waitFor();
  await shot(page, "topics");

  // A group named for a Fact, with its count; its chip dims every other tile.
  const chip = page.getByRole("button", { name: /Harbour|Orchard|Observatory/ }).first();
  await chip.waitFor();
  const chipText = (await chip.textContent()) ?? "";
  const count = Number(/(\d[\d,]*)\s*$/.exec(chipText)?.[1]?.replace(/,/g, ""));
  expect(count).toBeGreaterThan(0);
  expect(await chip.getAttribute("aria-pressed")).toBe("false");
  await chip.click();
  expect(await poll(async () => (await dimmedTiles(page).count()) === seeded.total - count)).toBeTrue();
  expect(await chip.getAttribute("aria-pressed")).toBe("true");
  await shot(page, "group-dimmed");
  await page.getByRole("button", { name: /^All parts/ }).click();
  await waitForCount(dimmedTiles(page), 0);

  // The filter dims what does not match and says how many do; Esc clears it
  // and gives the grid focus back without closing the map.
  const filter = page.getByRole("textbox", { name: "Filter parts" });
  await filter.fill("telescope");
  await page.getByText(/^\d+ of \d+ parts$/).waitFor();
  const lit = seeded.total - (await dimmedTiles(page).count());
  expect(lit).toBeGreaterThan(0);
  expect(lit).toBeLessThan(seeded.total);
  await filter.press("Escape");
  await waitForCount(dimmedTiles(page), 0);
  expect(await filter.inputValue()).toBe("");
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Story grid");
  expect(await page.evaluate(() => location.hash)).toMatch(/\/map$/);

  // An arrow moves the cursor to another tile. The part ids place the tiles,
  // so the first tile can be at any edge. Each ArrowLeft goes at least one
  // column left: this many presses reach the left edge, which always has a
  // tile to its right.
  for (let step = 0; step < seeded.total; step += 1) await page.keyboard.press("ArrowLeft");
  const before = await selectedTile(page).getAttribute("aria-label");
  expect(before).not.toBeNull();
  await page.keyboard.press("ArrowRight");
  expect(await poll(async () => (await selectedTile(page).getAttribute("aria-label")) !== before)).toBeTrue();

  // `l` opens the take under the cursor in the path view.
  const label = (await selectedTile(page).getAttribute("aria-label")) ?? "";
  const mark = /\b([hotx]\d{1,2}) /.exec(label)?.[1] ?? "";
  expect(mark).not.toBe("");
  await page.keyboard.press("l");
  await waitForView(page, "Path");
  expect(await poll(async () => ((await page.locator('[role="option"][aria-selected="true"]').first().textContent()) ?? "").includes(mark))).toBeTrue();
  expect(await page.evaluate(() => location.hash)).toMatch(/\/map$/);

  for (let step = 0; step < 3; step += 1) await page.keyboard.press("m");
  await waitForView(page, "Grid");
  await tiles(page).first().waitFor();

  // Enter on a tile of another line switches to that line and closes the map.
  const other = seeded.ids.get("o10")!;
  await tiles(page).filter({ hasText: "o10" }).first().click();
  await page.keyboard.press("Enter");
  await waitForHash(page, new RegExp(`/story/${seeded.storyId}$`));
  await page.locator(".part").first().waitFor();
  expect((await api.loadStory(seeded.storyId)).path.some((node) => node.id === other)).toBeTrue();
}, 120_000);

/** Each tile's opening words and place, for comparing two layouts. */
async function tilePlaces(page: Page): Promise<Map<string, { left: number; top: number }>> {
  const places = await grid(page).getByRole("option").evaluateAll((nodes) => nodes.map((node) => {
    const element = node as HTMLElement;
    return [element.textContent ?? "", parseFloat(element.style.left), parseFloat(element.style.top)] as const;
  }));
  return new Map(places.map(([text, left, top]) => [text, { left, top }] as const));
}

test("case 2: a new take does not reshuffle the grid, and a rewritten part joins its new group", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const api = await openInspectionApi(web);
  const seeded = await seedTopicStory(api);
  const page = await openTestPage(await sharedBrowser());
  await openStoryPage(page, web, seeded.storyId);
  await openGrid(page);
  await waitForCount(tiles(page), seeded.total);
  await page.waitForTimeout(500);
  const before = await tilePlaces(page);

  await page.keyboard.press("Escape");
  await waitForHash(page, new RegExp(`/story/${seeded.storyId}$`));
  await retryOnBusy(() => api.createNode(seeded.storyId, {
    text: "h07 The harbour and the ship moored beside the dock and the mast again.", parentId: seeded.ids.get("h06")!
  }));
  await page.getByRole("button", { name: "Map (m)" }).click();
  await page.getByRole("listbox", { name: "Story map" }).waitFor();
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("m");
  await waitForView(page, "Grid");
  await waitForCount(tiles(page), seeded.total + 1);
  // The glide takes about 300 ms.
  await page.waitForTimeout(900);
  const after = await tilePlaces(page);

  const pitch = 118;
  let kept = 0;
  for (const [text, place] of before) {
    const moved = after.get(text);
    if (moved !== undefined && Math.abs(moved.left - place.left) <= pitch && Math.abs(moved.top - place.top) <= pitch) kept += 1;
  }
  expect(kept / before.size).toBeGreaterThanOrEqual(0.85);

  // A part rewritten on another topic moves to that topic's group.
  const rewritten = tiles(page).filter({ hasText: "h02" }).first();
  expect(await rewritten.getAttribute("aria-label")).toContain("Harbour");
  await page.keyboard.press("Escape");
  await waitForHash(page, new RegExp(`/story/${seeded.storyId}$`));
  const part = (await api.loadStory(seeded.storyId)).path.find((node) => node.id === seeded.ids.get("h02"))!;
  await retryOnBusy(() => api.editNode(seeded.storyId, part, { text: "h02 The orchard and the apple ripened beside the cider and the bough." }));
  await page.getByRole("button", { name: "Map (m)" }).click();
  await page.getByRole("listbox", { name: "Story map" }).waitFor();
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("m");
  expect(await poll(async () => /^[^,]*, [^.]*Orchard/.test((await rewritten.getAttribute("aria-label")) ?? ""))).toBeTrue();
}, 120_000);

test("case 3: a large story opens at the overview, the DOM stays small, keys work while "
  + "the layout is made, and a narrow window does not overflow", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const seeded = await seedLargeStory(await openInspectionApi(web));
  const page = await openTestPage(await sharedBrowser());
  await page.addInitScript(() => {
    const longest: number[] = [];
    (window as unknown as { __longTasks: number[] }).__longTasks = longest;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longest.push(entry.duration);
    }).observe({ entryTypes: ["longtask"] });
  });
  await openStoryPage(page, web, seeded.storyId);
  // The layout is held back, so what the page does while it works can be seen.
  let release = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/grid-worker*", async (route) => {
    await held;
    await route.continue().catch(() => { /* The view closed, and its worker with it. */ });
  });

  await page.getByRole("button", { name: "Map (m)" }).click();
  await page.getByRole("listbox", { name: "Story map" }).waitFor();
  await page.evaluate(() => { (window as unknown as { __longTasks: number[] }).__longTasks.length = 0; });
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("m");
  await waitForView(page, "Grid");
  // A key answers at once while the layout is made.
  await page.keyboard.press("m");
  await waitForView(page, "Path");
  await page.keyboard.press("m");
  await waitForView(page, "Tree");
  for (let step = 0; step < 2; step += 1) await page.keyboard.press("m");
  await waitForView(page, "Grid");

  // A layout that comes while the writer types in a field leaves focus there.
  await page.getByText(/^Placing [\d,]+ parts…$/).waitFor();
  const search = page.getByRole("searchbox", { name: "Search stories" }).or(page.getByRole("textbox", { name: "Search stories" }));
  await search.click();
  await page.keyboard.type("Lar");
  release();
  await page.locator("canvas").waitFor();
  await page.keyboard.type("ge");
  expect(await search.inputValue()).toBe("Large");
  await search.fill("");
  await page.getByText("Overview", { exact: true }).waitFor();
  expect(await tiles(page).count()).toBeLessThan(2);
  await shot(page, "overview");
  const longTasks = await page.evaluate(() => (window as unknown as { __longTasks: number[] }).__longTasks);
  expect(Math.max(0, ...longTasks)).toBeLessThan(500);

  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByText("Titles", { exact: true }).waitFor();
  await tiles(page).first().waitFor();
  expect(await tiles(page).count()).toBeLessThan(400);
  expect(await tiles(page).count()).toBeGreaterThan(0);
  await shot(page, "titles-large");

  await page.setViewportSize({ width: 420, height: 800 });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThan(1);
  await shot(page, "narrow");
}, 240_000);

test("case 4: a short story shows a message instead of a grid, and m goes on to the path view", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const seeded = await seedForkedStory(await openInspectionApi(web));
  const page = await openTestPage(await sharedBrowser());
  await openStoryPage(page, web, seeded.storyId);
  await openGrid(page);
  await page.getByText(/The grid view needs at least 20 parts\. This story has \d+\./).waitFor();
  expect(await grid(page).count()).toBe(0);
  await page.keyboard.press("m");
  await waitForView(page, "Path");
}, 60_000);
