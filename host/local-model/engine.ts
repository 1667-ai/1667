import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** Everything that touches the llama.cpp program: unpack it, ask it for the
 * graphics hardware, and run one model with it. */

const WINDOWS = process.platform === "win32";
const SERVER_NAME = WINDOWS ? "llama-server.exe" : "llama-server";
/** A large model on a slow disk needs minutes to load. */
const START_TIMEOUT_MS = 10 * 60_000;
const STOP_TIMEOUT_MS = 5_000;

export interface EngineDevice {
  readonly name: string;
  readonly memoryBytes: number;
}

export interface ModelServer {
  /** Resolves when the program ends without a call of `stop`. */
  readonly died: Promise<void>;
  stop(): Promise<void>;
}

export interface ModelServerOptions {
  readonly program: string;
  readonly modelFile: string;
  /** The model name that the server reports. */
  readonly alias: string;
  readonly port: number;
  readonly contextTokens: number;
  readonly logFile: string;
  /** Names this process and the server, for `stopRecordedServer`. */
  readonly ownerFile: string;
  readonly signal: AbortSignal;
}

export async function findEngine(directory: string): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true, recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const found = entries.find((entry) => entry.isFile() && entry.name === SERVER_NAME);
  return found === undefined ? null : path.join(found.parentPath, found.name);
}

/** Unpacks beside `directory` and renames at the end, so an engine folder that
 * exists is complete. `tar` is a part of Windows 10 and later, and there it
 * reads a zip file too. */
export async function unpackEngine(archive: string, directory: string): Promise<string> {
  const temporary = `${directory}.unpack`;
  await rm(temporary, { recursive: true, force: true });
  await mkdir(temporary, { recursive: true });
  const tar = WINDOWS ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  await run(tar, ["-xf", archive, "-C", temporary]);
  const program = await findEngine(temporary);
  if (program === null) throw new Error("The downloaded engine holds no server program.");
  if (!WINDOWS) await chmod(program, 0o755);
  await rename(temporary, directory);
  return path.join(directory, path.relative(temporary, program));
}

/** The graphics hardware that the engine can use, as `--list-devices` prints
 * it: `  Vulkan0: NVIDIA GeForce RTX 3060 (12288 MiB, 11500 MiB free)`. */
export async function listDevices(program: string): Promise<readonly EngineDevice[]> {
  const output = await run(program, ["--list-devices"]);
  return [...output.matchAll(/^ {2}[^:\n]+: (.+) \((\d+) MiB, \d+ MiB free\)/gmu)]
    .map((match) => ({ name: match[1]!, memoryBytes: Number(match[2]) * 1_024 ** 2 }))
    // A Mac lists its processor libraries as a device without memory.
    .filter((device) => device.memoryBytes > 0);
}

/** The model that a server on `port` reports, or null when none answers. */
export async function servedModel(port: number): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: AbortSignal.timeout(2_000) });
    const body = await response.json() as { data?: readonly { id?: unknown }[] };
    const id = body.data?.[0]?.id;
    return typeof id === "string" ? id : "unknown";
  } catch {
    return null;
  }
}

export async function startModelServer(options: ModelServerOptions): Promise<ModelServer> {
  const log = openSync(options.logFile, "w");
  const child = spawn(options.program, [
    "--model", options.modelFile,
    "--alias", options.alias,
    "--host", "127.0.0.1",
    "--port", String(options.port),
    "--ctx-size", String(options.contextTokens),
    "--parallel", "1",
    // A thought costs minutes on a computer without a graphics card.
    "--reasoning", "off",
    "--no-ui",
    "--offline",
    // Without these two, every website in the browser could use the model and
    // read the text that it holds.
    "--cors-origins", "localhost",
    "--no-slots"
  ], { env: engineEnvironment(), stdio: ["ignore", log, log], windowsHide: true });
  closeSync(log);

  let ended = false;
  let stopping = false;
  const exit = new Promise<void>((resolve) => {
    child.once("exit", () => { ended = true; resolve(); });
    child.once("error", () => { ended = true; resolve(); });
  });
  const stop = async (): Promise<void> => {
    stopping = true;
    await stopChild(child, exit, () => ended);
    await rm(options.ownerFile, { force: true });
  };

  await writeFile(options.ownerFile, JSON.stringify({ owner: process.pid, server: child.pid }));
  const deadline = Date.now() + START_TIMEOUT_MS;
  // `ended` counts first: another program on the port can answer too.
  while (ended || !await healthy(options.port)) {
    if (options.signal.aborted || ended || Date.now() > deadline) {
      await stop();
      options.signal.throwIfAborted();
      throw new Error(`The model did not start. ${await lastLogLine(options.logFile)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    died: new Promise((resolve) => { void exit.then(() => { if (!stopping) resolve(); }); }),
    stop
  };
}

/** Stops the server that `ownerFile` names, or with `onlyAbandoned` only if the
 * 1667 that started it is gone. Call it only while the server answers, so the
 * number is still its own. */
export async function stopRecordedServer(ownerFile: string, onlyAbandoned: boolean): Promise<boolean> {
  let ids: { owner?: unknown; server?: unknown };
  try {
    ids = JSON.parse(await readFile(ownerFile, "utf8")) as typeof ids;
  } catch {
    return false;
  }
  if (typeof ids.owner !== "number" || typeof ids.server !== "number") return false;
  if ((onlyAbandoned && isAlive(ids.owner)) || !isAlive(ids.server)) return false;
  process.kill(ids.server);
  for (let wait = 0; wait < 50 && isAlive(ids.server); wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !isAlive(ids.server);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function healthy(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

async function stopChild(child: ChildProcess, exit: Promise<void>, ended: () => boolean): Promise<void> {
  if (ended()) return;
  child.kill();
  const force = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
  await exit;
  clearTimeout(force);
}

async function lastLogLine(logFile: string): Promise<string> {
  const lines = (await readFile(logFile, "utf8")).split("\n").map((line) => line.trim()).filter(Boolean);
  const line = lines.findLast((candidate) => /error|failed|unable|cannot/iu.test(candidate)) ?? lines.at(-1);
  return line === undefined ? "It wrote no message." : `It wrote: ${line.slice(0, 300)}`;
}

/** The engine needs no key of the writer, and its own `LLAMA_` variables
 * would change the options above. The rest stays, for the graphics drivers. */
function engineEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(
    ([name]) => !/^(?:LLAMA|GGML|HF)_|KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/iu.test(name)
  ));
}

async function run(program: string, args: readonly string[]): Promise<string> {
  const child = spawn(program, args, {
    env: engineEnvironment(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code === 0) return stdout;
  if (/GLIBC(?:XX)?_\d/u.test(stderr)) {
    throw new Error("This Linux system is too old for a local model. It must be as new as Ubuntu 24.04.");
  }
  throw new Error(`${path.basename(program)} ended with code ${code}. ${stderr.trim().slice(-300)}`);
}
