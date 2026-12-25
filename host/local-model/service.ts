import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  LocalModelChoice,
  LocalModelCommand,
  LocalModelPhase,
  LocalModelStatus
} from "../../shared/local-model.js";
import { withPrivateFileLock } from "../../server/private-file-lock.js";
import { loadLocalModelCatalog, type CatalogModel, type LocalModelCatalog } from "./catalog.js";
import { deleteFile, downloadFile, hasFile, storedBytes } from "./download.js";
import {
  findEngine,
  listDevices,
  servedModel,
  startModelServer,
  stopRecordedServer,
  unpackEngine,
  type EngineDevice,
  type ModelServer
} from "./engine.js";

/**
 * Downloads a model program and a model, runs them, and reports each step.
 * One task runs at a time; a new command ends the one before it. All files are
 * in one folder of the machine state, so every project shares them.
 */
export interface LocalModelService {
  status(): Promise<LocalModelStatus>;
  /** Starts the work and returns. Only a deletion is done when it returns. */
  run(command: LocalModelCommand): Promise<void>;
  close(): Promise<void>;
}

/** Shared memory of a processor's own graphics. It is large and slow, so it
 * must not lead to the large model. */
const SLOW_DEVICE = /\b(?:u?hd|iris|xe|radeon(?:\(tm\))?) graphics\b|llvmpipe|basic render/iu;

export async function createLocalModelService(directory: string): Promise<LocalModelService> {
  const catalog = await loadLocalModelCatalog();
  const stateFile = path.join(directory, "state.json");
  const ownerFile = path.join(directory, "server.json");
  const modelFile = (model: CatalogModel): string => path.join(directory, "models", model.fileName);

  const baseUrl = `http://127.0.0.1:${catalog.port}/v1`;

  let phase: LocalModelPhase = { kind: catalog.engine === null ? "unsupported" : "off" };
  let devices: readonly EngineDevice[] | null = null;
  /** The model that answers. `server` is null when another 1667 runs it. */
  let running: CatalogModel | null = null;
  let server: ModelServer | null = null;
  let current: AbortController | null = null;
  let queue: Promise<void> = Promise.resolve();

  /** `first` is the phase at once: the answer to the command already shows it,
   * so the page knows that work runs. */
  function begin(
    first: LocalModelPhase,
    work: (signal: AbortSignal, show: (next: LocalModelPhase) => void) => Promise<void>
  ): void {
    current?.abort();
    const own = new AbortController();
    current = own;
    phase = first;
    const show = (next: LocalModelPhase): void => { if (!own.signal.aborted) phase = next; };
    queue = queue.then(async () => {
      try {
        if (!own.signal.aborted) await work(own.signal, show);
      } catch (error) {
        show({ kind: "failed", message: error instanceof Error ? error.message : String(error) });
      }
    });
  }

  /** Every open project uses the same files. The second one that needs them
   * waits, and then finds the work done. */
  async function locked<T>(name: string, signal: AbortSignal | null, work: () => Promise<T>): Promise<T> {
    return await withPrivateFileLock({
      directory,
      fileName: `${name}.lock`,
      directoryLabel: "The folder of the local model",
      timeoutMs: signal === null ? 0 : Number.POSITIVE_INFINITY,
      ...(signal === null ? {} : { signal }),
      contentionMessage: () => "Another open project downloads this model now."
    }, work);
  }

  function ready(model: CatalogModel, connect: boolean): LocalModelPhase {
    return {
      kind: "ready",
      modelId: model.id,
      connect,
      endpoint: { baseUrl, model: model.id, contextTokens: catalog.contextTokens }
    };
  }

  /** What the writer sees when no work runs. */
  function rest(): LocalModelPhase {
    if (running !== null) return ready(running, false);
    return { kind: devices === null ? "off" : "choose" };
  }

  /** Stops the model, also when another 1667 started it: there is one model
   * for the whole computer, and the last command counts. */
  async function stopServer(): Promise<void> {
    running = null;
    if (server !== null) {
      await server.stop();
      server = null;
    } else if (await servesOurModel()) {
      await stopRecordedServer(ownerFile, false);
    }
  }

  async function servesOurModel(): Promise<boolean> {
    const served = await servedModel(catalog.port);
    return catalog.models.some(({ id }) => id === served);
  }

  async function prepareEngine(signal: AbortSignal, show: (next: LocalModelPhase) => void): Promise<string> {
    const build = catalog.engine;
    if (build === null) throw new Error("1667 cannot run a model on this system.");
    const home = path.join(directory, "engine", build.id);
    const program = await findEngine(home) ?? await locked("engine", signal, async () => {
      const unpacked = await findEngine(home);
      if (unpacked !== null) return unpacked;
      const archive = path.join(directory, "engine", path.basename(new URL(build.url).pathname));
      await downloadFile(build, archive, (receivedBytes) => {
        show({ kind: "checking", receivedBytes, totalBytes: build.bytes });
      }, signal);
      const fresh = await unpackEngine(archive, home);
      await rm(archive);
      return fresh;
    });
    devices ??= await listDevices(program);
    return program;
  }

  async function startModel(
    model: CatalogModel,
    connect: boolean,
    signal: AbortSignal,
    show: (next: LocalModelPhase) => void
  ): Promise<void> {
    const program = await prepareEngine(signal, show);
    const progress = downloadProgress(model, show);
    if (!await hasFile(modelFile(model), model.bytes)) {
      await locked(model.id, signal, async () => await downloadFile(model, modelFile(model), progress, signal));
    }
    show({ kind: "starting", modelId: model.id });
    await locked("server", signal, async () => await startServer(program, model, signal));
    running = model;
    await writeFile(stateFile, JSON.stringify({ modelId: model.id }));
    show(ready(model, connect));
  }

  async function startServer(program: string, model: CatalogModel, signal: AbortSignal): Promise<void> {
    // A second `1667 web` shares the server of the first one. A server whose
    // 1667 was killed has nobody to stop it, so this run replaces it.
    if (server !== null || await servedModel(catalog.port) !== model.id) await stopServer();
    else await stopRecordedServer(ownerFile, true);
    const served = await servedModel(catalog.port);
    if (served !== null && served !== model.id) {
      throw new Error(`Another program uses port ${catalog.port}. Close it, then try again.`);
    }
    if (served === null) {
      const started = await startModelServer({
        program,
        modelFile: modelFile(model),
        alias: model.id,
        port: catalog.port,
        contextTokens: catalog.contextTokens,
        logFile: path.join(directory, "server.log"),
        ownerFile,
        signal
      });
      server = started;
      void started.died.then(() => {
        if (server !== started) return;
        server = null;
        stopped();
      });
    }
  }

  /** Another 1667 runs the model. It can change the model or close. */
  async function followSharedServer(): Promise<void> {
    const served = await servedModel(catalog.port);
    if (phase.kind !== "ready" || server !== null || served === running?.id) return;
    const model = catalog.models.find(({ id }) => id === served);
    if (model === undefined) return stopped();
    running = model;
    phase = ready(model, phase.connect);
  }

  function stopped(): void {
    running = null;
    if (phase.kind === "ready") phase = { kind: "failed", message: "The model stopped. Start it again." };
  }

  async function deleteModel(model: CatalogModel): Promise<void> {
    // A server that stops still holds its file.
    if (phase.kind !== "downloading" && phase.kind !== "starting") await queue;
    if (("modelId" in phase && phase.modelId === model.id) || await servedModel(catalog.port) === model.id) {
      throw new Error(`1667 uses ${model.name} now. Turn it off first.`);
    }
    await locked(model.id, null, async () => await deleteFile(modelFile(model)));
  }

  async function run(command: LocalModelCommand): Promise<void> {
    if (phase.kind === "unsupported") return;
    if (command.action === "connected") {
      if (phase.kind === "ready") phase = { ...phase, connect: false };
      return;
    }
    if (command.action === "check") {
      begin({ kind: "checking", receivedBytes: 0, totalBytes: catalog.engine?.bytes ?? 0 }, async (signal, show) => {
        await prepareEngine(signal, show);
        show(rest());
      });
      return;
    }
    if (command.action === "cancel") {
      begin(rest(), async (_signal, show) => show(rest()));
      return;
    }
    if (command.action === "use" || command.action === "delete") {
      const model = catalog.models.find((candidate) => candidate.id === command.modelId);
      if (model === undefined) return;
      if (command.action === "delete") return await deleteModel(model);
      // It runs for another project. This one only has to connect.
      if (running === model) {
        begin(ready(model, true), async () => {});
        return;
      }
      begin(
        { kind: "downloading", modelId: model.id, receivedBytes: 0, totalBytes: model.bytes, bytesPerSecond: 0 },
        (signal, show) => startModel(model, true, signal, show)
      );
      return;
    }
    running = null;
    begin(rest(), async () => {
      await stopServer();
      await rm(stateFile, { force: true });
    });
  }

  await mkdir(directory, { recursive: true, mode: 0o700 });
  const saved = await savedModel(stateFile, catalog);
  if (saved !== null && await hasFile(modelFile(saved), saved.bytes)) {
    begin({ kind: "starting", modelId: saved.id }, (signal, show) => startModel(saved, false, signal, show));
  }

  return {
    run,
    status: async () => {
      const suggested = suggestModel(catalog, devices ?? []);
      if (phase.kind === "ready" && server === null) await followSharedServer();
      const choices = await Promise.all(catalog.models.map(async (model) => ({
        id: model.id,
        name: model.name,
        note: model.note,
        downloadBytes: model.bytes,
        storedBytes: await storedBytes(modelFile(model)),
        suggested: model.id === suggested
      })));
      return {
        phase: phase.kind === "downloading" ? { ...phase, receivedBytes: storedOf(choices, phase.modelId) } : phase,
        running: running?.id ?? null,
        baseUrl,
        device: devices === null ? null : deviceText(devices),
        choices
      };
    },
    close: async () => {
      current?.abort();
      await queue;
      // The model of another 1667 stays on.
      await server?.stop();
    }
  };
}

/** Another project can do the download, and then only the file shows it. */
function storedOf(choices: readonly LocalModelChoice[], modelId: string): number {
  return choices.find((choice) => choice.id === modelId)?.storedBytes ?? 0;
}

function suggestModel(catalog: LocalModelCatalog, devices: readonly EngineDevice[]): string | undefined {
  const memory = Math.max(0, ...devices
    .filter((device) => !SLOW_DEVICE.test(device.name))
    .map((device) => device.memoryBytes));
  return (catalog.models.findLast((model) => model.comfortableBytes <= memory) ?? catalog.models[0])?.id;
}

function deviceText(devices: readonly EngineDevice[]): string {
  if (devices.length === 0) return "No graphics card";
  return devices.map(({ name, memoryBytes }) => `${name} (${Math.round(memoryBytes / 1_024 ** 3)} GB)`).join(", ");
}

/** Turns byte counts into a phase with a speed that does not jump. */
function downloadProgress(model: CatalogModel, show: (next: LocalModelPhase) => void): (receivedBytes: number) => void {
  let since = Date.now();
  let from: number | null = null;
  let bytesPerSecond = 0;
  return (receivedBytes) => {
    from ??= receivedBytes;
    const seconds = (Date.now() - since) / 1_000;
    if (seconds >= 1) {
      const latest = (receivedBytes - from) / seconds;
      bytesPerSecond = bytesPerSecond === 0 ? latest : bytesPerSecond * 0.8 + latest * 0.2;
      since = Date.now();
      from = receivedBytes;
    }
    show({ kind: "downloading", modelId: model.id, receivedBytes, totalBytes: model.bytes, bytesPerSecond });
  };
}

async function savedModel(stateFile: string, catalog: LocalModelCatalog): Promise<CatalogModel | null> {
  try {
    const { modelId } = JSON.parse(await readFile(stateFile, "utf8")) as { modelId?: unknown };
    return catalog.models.find((model) => model.id === modelId) ?? null;
  } catch {
    return null;
  }
}
