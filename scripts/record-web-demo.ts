// Records the web half of the README GIF: `1667 web --demo` in Chrome.
//
// Run it through `scripts/render-demo.sh`, which composites this recording
// after the terminal one. It writes demo-out/1667-web-demo.mp4 at 1280x720,
// the same size as the VHS recording, so both halves share one frame.
//
// It drives the real web UI over the TUI's demo fixture, so nothing here is
// staged. The page is 1024x576 CSS pixels at a device scale of 1.25: the GIF
// shrinks every frame to 800px, and the larger scale keeps the serif text
// legible after that.
//
// Chrome sends a screencast frame only when the page changes, with a
// timestamp. Each frame is held until the next one, so the video keeps the
// real pacing of the script below. It needs Chrome (or
// AI_1667_WEB_UI_CHROME, as the browser tests use) and ffmpeg.
//
//   bun scripts/record-web-demo.ts

import { spawn } from "node:child_process";
import { link, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Locator, type Page } from "playwright-core";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const output = path.join(root, "demo-out", "1667-web-demo.mp4");
const READY_LINE = /^1667 web: serving the demo at (http:\/\/\S+)$/m;
const VIEWPORT = { width: 1024, height: 576 };
const DEVICE_SCALE = 1.25;
const FRAMERATE = 24;

interface Frame {
  readonly file: string;
  readonly at: number;
}

async function main(): Promise<void> {
  const work = await mkdtemp(path.join(tmpdir(), "1667-web-demo-"));
  const web = spawn(process.execPath, [path.join(root, "cli/src/standalone.ts"), "web", "--demo", "--no-open"], {
    env: { ...process.env, AI_1667_STATE: path.join(work, "state") },
    stdio: ["ignore", "pipe", "inherit"]
  });
  try {
    const url = await readyUrl(web.stdout);
    const executablePath = process.env.AI_1667_WEB_UI_CHROME;
    const browser = executablePath === undefined
      ? await chromium.launch({ channel: "chrome" })
      : await chromium.launch({ executablePath });
    try {
      const context = await browser.newContext({
        viewport: VIEWPORT,
        deviceScaleFactor: DEVICE_SCALE,
        colorScheme: "dark"
      });
      const page = await context.newPage();
      await page.goto(url);
      await page.getByRole("button", { name: /the lantern keeper/ }).waitFor();
      // Let the fonts settle before the first frame.
      await page.evaluate(async () => { await document.fonts.ready; });
      const frames = await record(page, path.join(work, "frames"), () => perform(page));
      await encode(frames, work);
    } finally {
      await browser.close();
    }
  } finally {
    web.kill("SIGINT");
    await rm(work, { recursive: true, force: true });
  }
}

/** The flow the GIF shows. It follows the terminal half: the same story,
 * now in the browser, with a direction streamed into a new part and the
 * map's tree view. The pauses are the pacing the reader sees. */
async function perform(page: Page): Promise<void> {
  await page.waitForTimeout(1_000);
  await click(page, page.getByRole("button", { name: /the lantern keeper/ }));
  await page.getByText("Outside, the storm leaned").waitFor();
  await page.waitForTimeout(1_200);

  const composer = page.getByPlaceholder("What happens next?");
  await composer.click();
  await composer.pressSequentially("let the unlit lantern answer", { delay: 35 });
  await page.waitForTimeout(400);
  await composer.press("Enter");
  await page.getByText("though no door had opened").waitFor();
  await page.waitForTimeout(1_400);

  await click(page, page.getByRole("button", { name: "Map (m)" }));
  await page.waitForTimeout(900);
  await click(page, page.getByRole("button", { name: "Tree", exact: true }));
  await page.waitForTimeout(2_200);
}

/** Click, then move the pointer off the page content: the recording has no
 * pointer, so a hover style left on a control would look like a fault. */
async function click(page: Page, target: Locator): Promise<void> {
  await target.click();
  await page.mouse.move(0, 0);
}

async function record(page: Page, directory: string, script: () => Promise<void>): Promise<Frame[]> {
  await mkdir(directory, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames: Frame[] = [];
  const writes: Promise<void>[] = [];
  cdp.on("Page.screencastFrame", (event) => {
    const file = path.join(directory, `${String(frames.length).padStart(5, "0")}.png`);
    frames.push({ file, at: event.metadata.timestamp ?? Date.now() / 1_000 });
    writes.push(writeFile(file, Buffer.from(event.data, "base64")));
    void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId });
  });
  await cdp.send("Page.startScreencast", {
    format: "png",
    maxWidth: VIEWPORT.width * DEVICE_SCALE,
    maxHeight: VIEWPORT.height * DEVICE_SCALE
  });
  await script();
  const end = Date.now() / 1_000;
  await cdp.send("Page.stopScreencast");
  await Promise.all(writes);
  if (frames.length === 0) throw new Error("Chrome sent no screencast frames");
  return [...frames, { file: frames.at(-1)!.file, at: end }];
}

/** Resample to a constant 24 fps, the terminal recording's rate: each
 * output frame shows the newest screencast frame at its time. Hard links
 * repeat a frame without copying it. (ffmpeg's concat demuxer cannot do
 * this: it gives every still image at least 1/25 s, which stretches a burst
 * of 60 fps frames.) */
async function encode(frames: readonly Frame[], work: string): Promise<void> {
  const sequence = path.join(work, "sequence");
  await mkdir(sequence, { recursive: true });
  const start = frames[0]!.at;
  const count = Math.round((frames.at(-1)!.at - start) * FRAMERATE);
  let source = 0;
  for (let index = 0; index < count; index += 1) {
    const at = start + index / FRAMERATE;
    while (source + 1 < frames.length && frames[source + 1]!.at <= at) source += 1;
    await link(frames[source]!.file, path.join(sequence, `${String(index).padStart(5, "0")}.png`));
  }
  await mkdir(path.dirname(output), { recursive: true });
  await run("ffmpeg", [
    "-v", "error", "-y", "-framerate", String(FRAMERATE), "-i", path.join(sequence, "%05d.png"),
    "-vf", "scale=1280:720:flags=lanczos,format=yuv420p",
    "-c:v", "libx264", "-preset", "slow", "-crf", "18",
    output
  ]);
  process.stdout.write(
    `wrote ${path.relative(root, output)}: ${(count / FRAMERATE).toFixed(1)}s from ${frames.length - 1} frames\n`
  );
}

function readyUrl(stdout: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    stdout.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const match = READY_LINE.exec(text);
      if (match !== null) resolve(match[1]!);
    });
    stdout.once("end", () => reject(new Error("1667 web --demo exited before it printed its URL")));
  });
}

function run(command: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

await main();
