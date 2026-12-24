import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  LocalModelCommand,
  LocalModelPhase,
  LocalModelStatus
} from "../../shared/local-model.js";
import { loadLocalModelCatalog, type CatalogModel, type LocalModelCatalog } from "./catalog.js";
import { downloadFile, hasFile } from "./download.js";
import {
  findEngine,
  listDevices,
  servedModel,
  startModelServer,
  stopAbandonedServer,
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
  run(command: LocalModelCommand): void;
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

  let phase: LocalModelPhase = { kind: catalog.engine === null ? "unsupported" : "off" };
  let devices: readonly EngineDevice[] | null = null;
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

  async function prepareEngine(signal: AbortSignal, show: (next: LocalModelPhase) => void): Promise<string> {
    const build = catalog.engine;
    if (build === null) throw new Error("1667 cannot run a model on this system.");
    const home = path.join(directory, "engine", build.id);
    let program = await findEngine(home);
    if (program === null) {
      const archive = path.join(directory, "engine", path.basename(new URL(build.url).pathname));
      await downloadFile(build, archive, (receivedBytes) => {
        show({ kind: "checking", receivedBytes, totalBytes: build.bytes });
      }, signal);
      program = await unpackEngine(archive, home);
      await rm(archive);
    }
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
    await downloadFile(model, modelFile(model), progress, signal);
    show({ kind: "starting", modelId: model.id });
    await server?.stop();
    server = null;
    // A second `1667 web` shares the server of the first one. A server whose
    // 1667 was killed has nobody to stop it, so this run replaces it.
    let running = await servedModel(catalog.port);
    if (catalog.models.some(({ id }) => id === running) && await stopAbandonedServer(ownerFile)) running = null;
    if (running !== null && running !== model.id) {
      throw new Error(`Another program uses port ${catalog.port}. Close it, then try again.`);
    }
    if (running === null) {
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
        phase = { kind: "failed", message: "The model stopped. Start it again." };
      });
    }
    await writeFile(stateFile, JSON.stringify({ modelId: model.id }));
    show({
      kind: "ready",
      modelId: model.id,
      connect,
      endpoint: {
        baseUrl: `http://127.0.0.1:${catalog.port}/v1`,
        model: model.id,
        contextTokens: catalog.contextTokens
      }
    });
  }

  function run(command: LocalModelCommand): void {
    if (phase.kind === "unsupported") return;
    if (command.action === "connected") {
      if (phase.kind === "ready") phase = { ...phase, connect: false };
      return;
    }
    if (command.action === "check") {
      begin({ kind: "checking", receivedBytes: 0, totalBytes: catalog.engine?.bytes ?? 0 }, async (signal, show) => {
        await prepareEngine(signal, show);
        show({ kind: "choose" });
      });
      return;
    }
    if (command.action === "use") {
      const model = catalog.models.find((candidate) => candidate.id === command.modelId);
      if (model === undefined) return;
      begin(
        { kind: "downloading", modelId: model.id, receivedBytes: 0, totalBytes: model.bytes, bytesPerSecond: 0 },
        (signal, show) => startModel(model, true, signal, show)
      );
      return;
    }
    begin({ kind: "off" }, async () => {
      await server?.stop();
      server = null;
      await rm(stateFile, { force: true });
    });
  }

  await mkdir(directory, { recursive: true });
  const saved = await savedModel(stateFile, catalog);
  if (saved !== null && await hasFile(modelFile(saved), saved.bytes)) {
    begin({ kind: "starting", modelId: saved.id }, (signal, show) => startModel(saved, false, signal, show));
  }

  return {
    run,
    status: async () => {
      const suggested = suggestModel(catalog, devices ?? []);
      return {
        phase,
        device: devices === null ? null : deviceText(devices),
        choices: await Promise.all(catalog.models.map(async (model) => ({
          id: model.id,
          name: model.name,
          note: model.note,
          downloadBytes: model.bytes,
          downloaded: await hasFile(modelFile(model), model.bytes),
          suggested: model.id === suggested
        })))
      };
    },
    close: async () => {
      current?.abort();
      await queue;
      await server?.stop();
      server = null;
    }
  };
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
