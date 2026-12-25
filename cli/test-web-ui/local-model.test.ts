import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Browser, Page } from "playwright-core";
import { loadWebAssets } from "../src/web-assets.js";
import { cleanupWebProcesses, scratchProject, spawnWeb } from "../test/web-e2e-fixture.js";
import {
  afterAllHook,
  cleanupWebUiPages,
  launchChrome,
  openInspectionApi,
  openTestPage
} from "./web-ui-fixture.js";

/**
 * A writer with no account and no model server: one button downloads a model
 * program and a model, runs them, and Continue writes with them. The program
 * here is a small stand-in for llama-server, served from this computer.
 */

let browser: Browser | null = null;
const servers: Server[] = [];
afterAllHook(async () => { await browser?.close(); });
afterEach(async () => {
  await cleanupWebUiPages();
  await cleanupWebProcesses();
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
});

const PROSE = "The lighthouse went dark at nine.";

/** Answers as llama-server does, for the requests that 1667 makes. */
function engineScript(): string {
  return `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes("--list-devices")) {
  console.log("Available devices:\\n  Vulkan0: Test Card 3000 (12288 MiB, 11500 MiB free)");
  process.exit(0);
}
const value = (name) => args[args.indexOf(name) + 1];
const json = (body) => Response.json(body);
if ((await Bun.file(value("--model")).bytes()).length !== ${MODEL_BYTES}) process.exit(3);
Bun.serve({ hostname: "127.0.0.1", port: Number(value("--port")), async fetch(request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return json({ status: "ok" });
  if (pathname === "/v1/models") return json({ object: "list", data: [{ id: value("--alias"), object: "model" }] });
  if (pathname === "/props") return json({ default_generation_settings: { n_ctx: Number(value("--ctx-size")) } });
  if (pathname !== "/v1/chat/completions") return new Response(null, { status: 404 });
  const events = [
    { choices: [{ delta: { content: ${JSON.stringify(PROSE)} }, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] }
  ].map((event) => "data: " + JSON.stringify(event) + "\\n\\n").join("");
  return new Response(events + "data: [DONE]\\n\\n", { headers: { "content-type": "text/event-stream" } });
} });
`;
}
const MODEL_BYTES = 3_000_000;

/** Serves the files of a catalog. The first request for the model loses its
 * connection halfway, and the rest of the file waits for `finish`. The rest of
 * the small model never comes. */
async function downloads(root: string) {
  const folder = path.join(root, "llama-test");
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, "llama-server"), engineScript());
  await chmod(path.join(folder, "llama-server"), 0o755);
  const packed = spawnSync("tar", ["-czf", path.join(root, "engine.tar.gz"), "-C", root, "llama-test"]);
  expect(packed.status).toBe(0);
  const engine = await readFile(path.join(root, "engine.tar.gz"));
  const model = Buffer.alloc(MODEL_BYTES, "a story ");
  const ranges: (string | undefined)[] = [];
  let finish = (): void => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  const server = createServer(async (request, response) => {
    if (request.url === "/engine.tar.gz") return void response.end(engine);
    ranges.push(request.headers.range);
    if (request.headers.range === undefined) {
      response.writeHead(200, { "content-length": String(MODEL_BYTES) });
      response.write(model.subarray(0, MODEL_BYTES / 2), () => setTimeout(() => response.destroy(), 200));
      return;
    }
    if (request.url === "/small") return;
    await finished;
    response.writeHead(206);
    response.end(model.subarray(Number(/\d+/.exec(request.headers.range)![0])));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const pin = (bytes: Buffer) => ({ bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  const catalog = path.join(root, "catalog.json");
  const port = await freePort();
  await writeFile(catalog, JSON.stringify({
    port,
    contextTokens: 16_384,
    engine: { id: "llama-test", url: `${origin}/engine.tar.gz`, ...pin(engine) },
    models: [
      { id: "small", name: "Small Model", note: "Quick.", fileName: "small.gguf", url: `${origin}/small`, ...pin(model), comfortableBytes: 0 },
      { id: "large", name: "Large Model", note: "Better.", fileName: "large.gguf", url: `${origin}/large`, ...pin(model), comfortableBytes: 9 * 1_024 ** 3 }
    ]
  }));
  return { catalog, port, ranges, finish };
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function answers(port: number): Promise<boolean> {
  return await fetch(`http://127.0.0.1:${port}/health`).then((response) => response.ok, () => false);
}

async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let wait = 0; wait < 100; wait += 1) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The condition did not come true.");
}

async function screenshot(page: Page, name: string): Promise<void> {
  const directory = process.env.AI_1667_WEB_UI_SCREENSHOTS;
  if (directory === undefined) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: `${directory}/web-local-model-${name}.png`, animations: "disabled" });
}

test("one button downloads a model, runs it, and Continue writes with it, also after a restart", async () => {
  // A source run that builds the page first loses its handler for Ctrl+C.
  await loadWebAssets();
  const project = await scratchProject();
  const files = await downloads(path.dirname(project.dataDir));
  const env = { ...project.env, AI_1667_LOCAL_MODEL_CATALOG: files.catalog };
  const args = ["--data", project.dataDir, "--port", "0", "--no-open"];
  const web = await spawnWeb(args, env);
  browser ??= await launchChrome();
  const page = await openTestPage(browser, { viewport: { width: 1100, height: 760 } });
  page.setDefaultTimeout(10_000);
  await page.goto(web.url);
  await page.getByRole("button", { name: "New story" }).click();
  await page.getByRole("button", { name: "Connect a model" }).click();
  await screenshot(page, "1-offer");
  await page.getByRole("button", { name: "Use a free model on this computer" }).click();

  // The card has the memory for the larger model, so that one is suggested.
  await page.getByText("This computer: Test Card 3000 (12 GB).").waitFor();
  await page.getByText("Suggested. Better.").waitFor();
  await screenshot(page, "2-choose");
  await page.getByRole("button", { name: /^Download Large Model/ }).click();

  // The connection breaks at 50 percent. The writer is back in the story.
  await page.getByText("Large Model downloads: 50%.").waitFor();
  await screenshot(page, "3-download");
  await page.keyboard.press("Escape");
  await page.getByText(/^Large Model downloads: 50%\. Until then/).waitFor();
  await screenshot(page, "4-story");
  files.finish();
  await page.getByText("The model is ready. 1667 writes with it now.").waitFor();
  expect(files.ranges).toEqual([undefined, `bytes=${MODEL_BYTES / 2}-`]);

  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByText(PROSE, { exact: true }).waitFor();
  await screenshot(page, "5-part");
  const document = (await (await openInspectionApi(web)).getSettings()).document!;
  const model = document.models[document.profiles[document.routing.default]!.modelId]!;
  expect(document.connections[model.connectionId]!.preset).toBe("llama-cpp");
  await page.context().close();

  // The model stops with 1667 and starts with it. SIGINT is the Ctrl+C that
  // `1667 web` names as the way to stop.
  web.child.kill("SIGINT");
  expect({ ...await web.exit, stderr: web.stderrText() }).toEqual({ code: 0, signal: null, stderr: "" });
  expect(await answers(files.port)).toBeFalse();
  // A 1667 that is killed leaves its model behind. The next one replaces it.
  const killed = await spawnWeb(args, env);
  await until(() => answers(files.port));
  killed.child.kill("SIGKILL");
  await killed.exit;
  expect(await answers(files.port)).toBeTrue();
  // Here it runs for a second project, which connects with one more click.
  const again = await spawnWeb(["--data", `${project.dataDir}-2`, "--port", "0", "--no-open"], env);
  const second = await openTestPage(browser, { viewport: { width: 1100, height: 760 } });
  second.setDefaultTimeout(10_000);
  await second.goto(again.url);
  await second.getByRole("button", { name: "New story" }).click();
  await second.getByRole("button", { name: "Connect a model" }).click();
  await second.getByText("Large Model is ready").waitFor();
  await screenshot(second, "6-second-project");
  await second.getByRole("button", { name: "Use in this project" }).click();
  await second.getByText("The model is ready. 1667 writes with it now.").waitFor();
  await second.getByRole("button", { name: "Use in this project" }).waitFor({ state: "detached" });
  await second.getByRole("button", { name: "Dismiss" }).click();
  expect(files.ranges.length).toBe(2);

  // A model that stopped by itself is one click away, where the writer writes.
  const folder = path.join(project.env.AI_1667_STATE!, "local-model");
  process.kill((JSON.parse(await readFile(path.join(folder, "server.json"), "utf8")) as { server: number }).server);
  await until(async () => !await answers(files.port));
  await second.keyboard.press("Escape");
  await second.getByRole("button", { name: "New story" }).click();
  await second.getByRole("button", { name: "Continue", exact: true }).click();
  await second.getByText("Large Model is off, so 1667 cannot write with it.").waitFor();
  await screenshot(second, "7-off");
  await second.getByRole("button", { name: "Start", exact: true }).click();
  await second.getByText("The model is ready. 1667 writes with it now.").waitFor();
  await second.getByRole("button", { name: "Continue", exact: true }).click();
  await second.getByText(PROSE, { exact: true }).waitFor();

  // The model that writes stays on while the writer tries another download.
  await second.getByRole("button", { name: /^Settings/ }).click();
  await second.getByRole("button", { name: "Change model" }).click();
  await second.getByRole("button", { name: /^Download Small Model/ }).click();
  await second.getByText("Small Model downloads: 50%.").waitFor();
  expect(await answers(files.port)).toBeTrue();
  await second.getByRole("button", { name: "Cancel" }).click();
  await second.getByText("Large Model is ready").waitFor();

  // The first project opens again beside it, and shares the one model. There,
  // Turn off stops it for both.
  const beside = await spawnWeb(args, env);
  const first = await openTestPage(browser, { viewport: { width: 1100, height: 760 } });
  first.setDefaultTimeout(10_000);
  await first.goto(beside.url);
  await first.getByRole("button", { name: /^Settings/ }).click();
  await first.getByRole("button", { name: "Turn off" }).click();
  await until(async () => !await answers(files.port));
  await first.getByRole("button", { name: "Start Large Model" }).waitFor();
  await screenshot(first, "8-turned-off");
  expect((await readdir(path.join(folder, "models"))).toSorted()).toEqual(["large.gguf", "small.gguf.part"]);
  for (const name of ["Large Model", "Small Model"]) {
    await first.getByRole("button", { name: `Delete ${name}` }).click();
    await first.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await first.getByRole("button", { name: `Delete ${name}` }).waitFor({ state: "detached" });
  }
  expect(await readdir(path.join(folder, "models"))).toEqual([]);
  await second.keyboard.press("Escape");
  await second.getByRole("button", { name: "Connect a model" }).waitFor();
}, 60_000);
