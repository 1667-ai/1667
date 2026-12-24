import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { cpus, freemem, totalmem } from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { READY_LINE } from "../test/web-e2e-fixture.js";
import { launchChrome, openTestPage } from "./web-ui-fixture.js";

/** Temporary: the model on this computer, with the real program and the real
 * downloads. `.github/workflows/local-model-trial.yml` runs it. */
const PROGRAM = process.env.TRIAL_1667;
const MODEL = process.env.TRIAL_MODEL ?? "";
const SHOTS = process.env.TRIAL_SHOTS ?? "";

const started = Date.now();
const log = (label: string, value: unknown = ""): void =>
  console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${label}`, value);
const memory = (): string => `${(freemem() / 1e9).toFixed(1)} GB free of ${(totalmem() / 1e9).toFixed(1)} GB`;
const shot = (page: Page, name: string): Promise<unknown> => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const answers = (): Promise<boolean> =>
  fetch("http://127.0.0.1:16670/health").then((response) => response.ok, () => false);

async function start(): Promise<{ child: ChildProcess; url: string }> {
  const child = spawn(PROGRAM!, ["web", "--global", "--no-open"], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const url = await new Promise<string>((resolve, reject) => {
    const read = (chunk: Buffer): void => {
      output += chunk.toString("utf8");
      const match = READY_LINE.exec(output);
      if (match !== null) resolve(match[2]!);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => reject(new Error(`exit ${code}: ${output}`)));
  });
  return { child, url };
}

async function connection(page: Page): Promise<string> {
  return (await page.getByRole("region", { name: "Connection", exact: true }).innerText()).replace(/\s+/g, " ").slice(0, 400);
}

/** Sends one direction, and measures the first words and the whole part. */
async function write(page: Page, direction: string, index: number, name: string): Promise<void> {
  await page.getByRole("textbox", { name: "What happens next?" }).fill(direction);
  const sent = Date.now();
  await page.keyboard.press("Enter");
  let first: number | null = null;
  let text = "";
  for (;;) {
    await page.waitForTimeout(250);
    text = ((await page.locator(".part").allInnerTexts())[index] ?? "")
      .replace(/^PART \d+/i, "").replace(/(Waiting|Thinking|Writing)…/g, "").trim();
    if (first === null && text.split(/\s+/).length > 5) {
      first = Date.now() - sent;
      await shot(page, `${name}-streaming`);
    }
    const idle = (await page.getByRole("button", { name: "Continue", exact: true }).count()) === 1;
    if (first !== null && idle) break;
    if (Date.now() - sent > 900_000) throw new Error(`no part after 15 minutes: ${text}`);
  }
  log(`${name}: first words ${first} ms, whole part ${Date.now() - sent} ms, ${text.split(/\s+/).length} words`);
  log("text", text.slice(0, 700));
  await shot(page, `${name}-done`);
}

test.skipIf(PROGRAM === undefined)("one button downloads the real model, and it writes", async () => {
  mkdirSync(SHOTS, { recursive: true });
  log("machine", `${cpus().length} × ${cpus()[0]?.model}, ${memory()}`);
  const browser = await launchChrome();
  let { child, url } = await start();
  try {
    let page = await openTestPage(browser, { viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(60_000);
    await page.goto(url);
    await page.getByRole("button", { name: "New story" }).click();
    await page.getByRole("button", { name: "Connect a model" }).click();
    let from = Date.now();
    await page.getByRole("button", { name: "Use a free model on this computer" }).click();
    await page.getByText(/^This computer: /).waitFor();
    log(`engine ready after ${Date.now() - from} ms`, await connection(page));
    await shot(page, "1-choose");
    from = Date.now();
    await page.getByRole("button", { name: `Download ${MODEL}` }).click();
    await page.waitForTimeout(8_000);
    log("while it downloads", await connection(page));
    await shot(page, "2-download");
    await page.keyboard.press("Escape");
    await page.getByText("The model is ready. 1667 writes with it now.").waitFor({ timeout: 1_200_000 });
    log(`downloaded, started, and connected after ${Date.now() - from} ms`, memory());

    await write(page, "A lighthouse keeper finds a second set of footprints on the stairs.", 0, "3-part-1");
    await write(page, "She follows them up to the lamp room.", 1, "4-part-2");
    log("memory after two parts", memory());

    // A story of about 2,000 words: how long the model reads before it writes.
    await page.getByRole("button", { name: "New story" }).click();
    await page.getByText("This story has no text yet").waitFor();
    const words = "the keeper climbed past cold iron rails while rain beat hard on old glass and gulls cried over black water near a silent town".split(" ");
    let seed = 7;
    const long = Array.from({ length: 2_000 }, () => words[(seed = (seed * 48_271) % 2_147_483_647) % words.length]).join(" ");
    await write(page, `Continue this story. ${long}`, 0, "5-long");
    await page.context().close();

    // A kill gives 1667 no chance to stop its model. The next run replaces it.
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    log("the model answers after a kill of 1667", await answers());
    from = Date.now();
    ({ child, url } = await start());
    page = await openTestPage(browser, { viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(60_000);
    await page.goto(url);
    await page.getByRole("button", { name: /^Settings \(,\)/ }).click();
    await page.getByText(`${MODEL} is ready`).waitFor({ timeout: 300_000 });
    log(`ready after a restart in ${Date.now() - from} ms`, await connection(page));
    await page.getByText(`${MODEL} is ready`).scrollIntoViewIfNeeded();
    await shot(page, "6-restarted");
    await page.getByRole("button", { name: "Turn off" }).click();
    await page.waitForTimeout(8_000);
    expect(await answers()).toBeFalse();
    log("the model is off");

    if (process.platform !== "win32") {
      await page.getByRole("button", { name: "Use a free model on this computer" }).click();
      await page.getByRole("button", { name: `Start ${MODEL}` }).click();
      await page.getByText(`${MODEL} is ready`).waitFor({ timeout: 300_000 });
      child.kill("SIGINT");
      await new Promise((resolve) => child.once("exit", resolve));
      expect(await answers()).toBeFalse();
      log("Ctrl+C stopped the model too");
    }
  } finally {
    await browser.close();
    child.kill();
  }
}, 3_000_000);
