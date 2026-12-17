import { afterEach, expect, test } from "bun:test";
import type { Browser, Page } from "playwright-core";
import { cleanupWebProcesses, scratchProject, spawnWeb } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  collectPageDiagnostics,
  launchChrome,
  openInspectionApi,
  openTestPage
} from "./web-ui-fixture.js";

/**
 * The React shell in a real browser (#409 step 3): connection screens, the
 * design system, and the bundled fonts. Cases 4–9 (the Library's own
 * create/rename/delete/search interactions) are `library-crud.test.ts`,
 * added with step 4. Locators are by role and accessible name — never a CSS
 * class, which the design is free to rename.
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

test("case 1: the printed URL shows the Library and the project label; "
  + "the address bar loses #token; there are no CSP violations", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const page = await openTestPage(await sharedBrowser());
  const diagnostics = await collectPageDiagnostics(page);

  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();
  expect(page.url()).not.toContain("token=");
  await page.getByTitle(web.projectRoot).waitFor();

  // Give any async CSP report / console error time to arrive.
  await page.waitForTimeout(300);
  expect(diagnostics.cspViolations).toEqual([]);
  expect(diagnostics.consoleErrors).toEqual([]);
}, 30_000);

test("case 2: the bundled prose font loads and renders", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const api = await openInspectionApi(web);
  const created = await api.createStory("Font check");

  const page = await openTestPage(await sharedBrowser());
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();

  await page.evaluate((id) => {
    location.hash = `#/story/${id}`;
  }, created.id);
  const empty = page.getByText("This story has no text yet.");
  await empty.waitFor();
  await page.evaluate(() => document.fonts.ready);

  const loaded = await page.evaluate(
    () => document.fonts.check('16px "Newsreader Variable"')
  );
  expect(loaded).toBeTrue();
  const fontFamily = await empty.evaluate((element) => getComputedStyle(element).fontFamily);
  expect(fontFamily).toContain("Newsreader");
}, 30_000);

test("case 3: no token in the fragment or storage shows the Locked screen", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const page = await openTestPage(await sharedBrowser());

  await page.goto(web.origin);
  await page.getByText("Open the address that 1667 web printed in the terminal.").waitFor();
}, 30_000);

test("case 10: theme follows the OS by default; the toggle sets an explicit override", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const page = await openTestPage(await sharedBrowser(), { colorScheme: "dark" });

  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();

  expect(await page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBeNull();
  // `--bg` for the default "ink" palette in dark mode: #131318.
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(19, 19, 24)");

  await page.getByRole("button", { name: "Light theme" }).click();

  expect(await page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("light");
  // The light branch of the same token: #f7f8fa.
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(247, 248, 250)");
}, 30_000);

async function trackSockets(page: Page): Promise<void> {
  // Records every WebSocket the page opens, installed before any page
  // script runs (so it is armed before the app's own bridge connection) —
  // lets this test force-close the bridge socket itself, a client-side
  // network drop the backend never sees, unlike case 11's SIGKILL (which
  // can never come back).
  await page.addInitScript(() => {
    const NativeWebSocket = window.WebSocket;
    const sockets: WebSocket[] = [];
    (window as unknown as { __testSockets: WebSocket[] }).__testSockets = sockets;
    class RecordingWebSocket extends NativeWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        sockets.push(this);
      }
    }
    window.WebSocket = RecordingWebSocket as unknown as typeof WebSocket;
  });
}

async function disconnect(page: Page): Promise<void> {
  await page.evaluate(() => {
    const sockets = (window as unknown as { __testSockets: WebSocket[] }).__testSockets;
    sockets[sockets.length - 1]?.close();
  });
  await page.getByText("The connection to 1667 closed.").waitFor();
}

test("edited advisor directions survive a disconnect and Reconnect and warn before reload", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"],
    { ...project.env, AI_1667_DRY_RUN_WORD_DELAY_MS: "0" });
  const api = await openInspectionApi(web);
  const story = await api.createStory("North Light");
  const page = await openTestPage(await sharedBrowser());
  await trackSockets(page);
  await page.goto(web.url);
  await page.getByRole("button", { name: /North Light/ }).first().click();
  await page.getByRole("heading", { name: "North Light" }).waitFor();
  await page.keyboard.press("Shift+A");
  const dialog = page.getByRole("dialog", { name: "Suggested directions" });
  const edit = "Stop the boat at the lighthouse.";
  await dialog.getByRole("textbox", { name: "Direction 1" }).fill(edit);
  await dialog.getByRole("checkbox").first().check();
  const warning = page.waitForEvent("dialog", { timeout: 5000 });
  const reload = page.evaluate(() => location.reload());
  const prompt = await warning;
  expect(prompt.type()).toBe("beforeunload");
  await prompt.dismiss();
  await reload;
  await disconnect(page);
  const recovery = page.getByRole("region", { name: "Unsaved work" });
  expect(await recovery.getByRole("textbox", { name: "Unsent advisor direction 1" }).inputValue()).toBe(edit);
  await page.getByRole("button", { name: "Reconnect" }).click();
  expect(await dialog.getByRole("textbox", { name: "Direction 1" }).inputValue()).toBe(edit);
  await dialog.getByRole("button", { name: "Continue · 1 take" }).click();
  await page.locator(".part").first().waitFor();
  await page.locator(".part-streaming").waitFor({ state: "detached" });
  expect((await api.loadStory(story.id)).path[0]?.instruction).toBe(edit);
}, 30_000);

test("a Reconnect after the connection drops (backend still running) reloads "
  + "the Library (review fix A2)", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const api = await openInspectionApi(web);
  const page = await openTestPage(await sharedBrowser());
  await trackSockets(page);
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();
  await disconnect(page);

  // Created while disconnected, so the page has never seen it: only an
  // actual re-fetch after Reconnect can show this row, not the Closed
  // overlay simply going away over stale content. With the old code
  // (`hasConnectedOnce` only ever true once), a Reconnect's own successful
  // connect never re-triggered a library refresh, so this row would never
  // appear without a full page reload.
  await api.createStory("Created While Offline");

  await page.getByRole("button", { name: "Reconnect" }).click();

  await page.getByRole("button", { name: /Created While Offline/ }).waitFor();
}, 30_000);

test("case 11: killing the backend shows the Closed overlay with a Reconnect button", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const page = await openTestPage(await sharedBrowser());

  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).waitFor();

  web.child.kill("SIGKILL");

  await page.getByText("The connection to 1667 closed.").waitFor();
  await page.getByRole("button", { name: "Reconnect" }).waitFor();
}, 30_000);
