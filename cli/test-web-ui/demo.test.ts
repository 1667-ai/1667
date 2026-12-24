import { afterEach, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Browser } from "playwright-core";
import { cleanupWebProcesses, scratchProject, spawnWebRaw } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  collectPageDiagnostics,
  launchChrome,
  openTestPage
} from "./web-ui-fixture.js";

/**
 * `1667 web --demo`: the web UI over the TUI's demo fixture, run in the tab.
 * The README GIF records this page (`scripts/record-web-demo.ts`), so this
 * case walks the same path: the Library, the story, a direction, the streamed
 * part, and the map.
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

const DEMO_LINE = /^1667 web: serving the demo at (http:\/\/\S+)$/m;

test("web --demo writes in the demo story without a project and writes no files", async () => {
  const scratch = await scratchProject();
  const web = spawnWebRaw(["--demo", "--port", "0", "--no-open"], scratch.env);
  const url = await new Promise<string>((resolve, reject) => {
    web.child.stdout.on("data", () => {
      const match = DEMO_LINE.exec(web.stdoutText());
      if (match !== null) resolve(match[1]!);
    });
    void web.exit.then(() => reject(new Error(`1667 web --demo exited: ${web.stderrText()}`)));
  });
  expect(new URL(url).search).toBe("?demo");
  expect(new URL(url).hash).toBe("");

  const page = await openTestPage(await sharedBrowser());
  const diagnostics = await collectPageDiagnostics(page);
  await page.goto(url);
  await page.getByRole("button", { name: /the lantern keeper/ }).click();
  await page.getByText("Outside, the storm leaned").waitFor();

  const composer = page.getByPlaceholder("What happens next?");
  await composer.fill("let the unlit lantern answer");
  await composer.press("Enter");
  await page.getByText("The lantern flame bent toward the compass, though no door had opened.").waitFor();
  // The demo shows how a model writes, so it does not ask for one.
  expect(await page.getByRole("button", { name: "Connect a model" }).count()).toBe(0);

  await page.getByRole("button", { name: "Map (m)" }).click();
  await page.getByRole("button", { name: "Tree", exact: true }).click();
  expect(await page.getByRole("button", { name: "Tree", exact: true }).getAttribute("aria-pressed")).toBe("true");
  expect(diagnostics.consoleErrors).toEqual([]);
  expect(diagnostics.cspViolations).toEqual([]);

  // The page never opened the bridge, so nothing reached a project, and the
  // command made no state directory either.
  expect(await readdir(path.dirname(scratch.dataDir))).toEqual([]);
});

test("web --demo refuses a project option", async () => {
  const scratch = await scratchProject();
  const web = spawnWebRaw(["--demo", "--data", scratch.dataDir], scratch.env);
  expect((await web.exit).code).not.toBe(0);
  expect(web.stderrText()).toContain("--data cannot be used with --demo");
});
