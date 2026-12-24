import { afterEach, expect, test } from "bun:test";
import type { Browser } from "playwright-core";
import type { StoryApi } from "../../client/api.js";
import { createDurableMutationId } from "../../shared/durable-mutation-id.js";
import { applyBasicSettingsDraft } from "../../shared/settings-basic-draft.js";
import { DRY_RUN_WORD_DELAY_VARIABLE } from "../../server/providers.js";
import { cleanupWebProcesses, scratchProject, spawnWeb } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  launchChrome,
  openInspectionApi,
  openTestPage
} from "./web-ui-fixture.js";

/**
 * What a new writer sees after `1667 web --global`: a project name that is not
 * a folder of the system, and the reason why Continue writes sample text.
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

/** Saves a model server as the provider. No case here sends it a request. */
async function connectModel(api: StoryApi): Promise<void> {
  const view = await api.getSettings();
  if (view.dataFormat !== 2 || !view.editable) throw new Error("expected editable settings");
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    transportOperationId: `first-run-test:${mutationId}`,
    mutationId,
    expectedStateGeneration: view.stateGeneration,
    document: applyBasicSettingsDraft(view.document, {
      ...view.effective, provider: "openai-compatible", baseUrl: "http://127.0.0.1:1", model: "a-model", apiKeyEnv: null
    })
  });
}

test("a new writer reads why Continue writes sample text, and one click leads to the Connection settings", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--global", "--port", "0", "--no-open"], {
    ...project.env, [DRY_RUN_WORD_DELAY_VARIABLE]: "1"
  });
  const api = await openInspectionApi(web);
  // Short, so the settings page must scroll to show the Connection section.
  const page = await openTestPage(await sharedBrowser(), { viewport: { width: 1100, height: 520 } });
  await page.goto(web.url);

  // The machine-wide project is a private folder of the system. Its path stays
  // in the tooltip only.
  await page.getByText("My stories", { exact: true }).waitFor();
  expect(await page.getByTitle(web.projectRoot).textContent()).toBe("My stories");

  await page.getByRole("button", { name: "New story" }).click();
  const notice = page.getByText("No model is connected, so 1667 writes sample text.");
  await notice.waitFor();

  await page.getByRole("button", { name: "Connect a model" }).click();
  const connection = page.getByRole("region", { name: "Connection" });
  await connection.waitFor();
  await page.waitForFunction(() => {
    const section = document.querySelector('section[aria-label="Connection"]');
    const top = section?.getBoundingClientRect().top ?? -1;
    return top >= 0 && top < innerHeight / 2;
  });

  // The next visit starts at the top again.
  await page.keyboard.press("Escape");
  await notice.waitFor();
  await page.getByRole("button", { name: /^Settings/ }).click();
  await page.getByText("Palette", { exact: true }).waitFor();
  expect(await page.getByRole("region", { name: "Display" }).evaluate(
    (section) => section.getBoundingClientRect().top >= 0
  )).toBeTrue();

  // The line goes away when a model is connected.
  await connectModel(api);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Continue", exact: true }).waitFor();
  await notice.waitFor({ state: "detached" });
}, 60_000);

test("a project folder keeps its own name in the sidebar", async () => {
  const project = await scratchProject();
  const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
  const page = await openTestPage(await sharedBrowser());
  await page.goto(web.url);
  await page.getByTitle(web.projectRoot).waitFor();
  expect(await page.getByTitle(web.projectRoot).textContent()).toBe("project");
}, 30_000);
