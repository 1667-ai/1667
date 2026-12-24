import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliRenderer, KeyEvent } from "@opentui/core";
import { storyApiFromWorkerTransport } from "../../client/worker-story-api.js";
import { factProposalPreference } from "../../host/fact-proposal-preference.js";
import { createWorkerHost } from "../../host/worker-host.js";
import { startHttpListener } from "../../server/http-listener.js";
import { ActionRuntime } from "../src/action-runtime.js";
import { createApi } from "../src/api.js";
import { handleKey, initialState } from "../src/app.js";
import { demoAppSource } from "../src/demo.js";
import { attachHttpServer } from "../../client/http-attach.js";
import { renderStoryScreen } from "../src/screens/story.js";
import { frameText } from "../src/screens/story/frame.js";
import { currentPartActions, openActions } from "../src/story-actions.js";
import { createWorkerStoryApi } from "../src/worker-api.js";
import { createWrapCache, type ProseStyle } from "../src/wrap.js";

export async function withTerminal(run: (terminal: Awaited<ReturnType<typeof terminalSession>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "1667-suggestions-"));
  await mkdir(join(root, "machine"), { mode: 0o700 });
  const worker = await createWorkerStoryApi({
    dataDir: join(root, "data"), machineDir: join(root, "machine"), printLogs: true
  });
  try {
    const terminal = await terminalSession(worker.api, root);
    try {
      await run(terminal);
    } finally {
      terminal.backend.dispose();
    }
  } finally {
    await worker.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

export async function terminalSession(api: Awaited<ReturnType<typeof createWorkerStoryApi>>["api"], root: string) {
  const preference = factProposalPreference(root, join(root, "machine"));
  const { id } = await api.createStory("Bridge");
  const payload = await api.createFact(id, { name: "Gate", tag: "North", text: "The gate is shut." });
  const source = { ...demoAppSource(), api, payload, demo: false, factProposalPreference: preference };
  const state = initialState(source, false);
  const cache = createWrapCache<ProseStyle>();
  const backend = new ActionRuntime(state, () => undefined);
  const dispatch = async (name: string, ctrl = false, shift = false, size?: { width: number; height: number }) => {
    const key = { name, sequence: ctrl ? String.fromCharCode(name.charCodeAt(0) - 96) : name, ctrl, shift, meta: false } as KeyEvent;
    await handleKey(key, state, source, cache, () => undefined, async () => undefined,
      () => undefined, size ? size as CliRenderer : null, undefined, undefined, backend);
  };
  const press = async (...args: Parameters<typeof dispatch>) => {
    await dispatch(...args);
    await backend.settle();
  };
  const panel = (width = 96, height = 24) => frameText(renderStoryScreen(state, { width, height, wrapCache: cache }).lines);
  const rewrite = async (sibling: boolean) => {
    const take = state.payload.path.at(-1)!;
    openActions(state, state.focusIndex, take.text.slice(0, 8), [
      { key: take.id + ":text", text: take.text, start: 0, end: 8 }
    ]);
    state.actions!.cursor = currentPartActions(state).findIndex(({ id }) => id === "rewrite-selection");
    await press("return");
    if (sibling) await press("s", true);
    else await press("return");
  };
  return { api, root, id, preference, state, source, backend, cache, dispatch, press, panel, rewrite };
}

export async function openClients(root: string, transport: "worker" | "http") {
  const dataDir = join(root, "data");
  const machineDir = join(root, "machine");
  await mkdir(machineDir, { mode: 0o700 });
  if (transport === "worker") {
    const host = await createWorkerHost({ dataDir, machineDir });
    return {
      reader: storyApiFromWorkerTransport(host.transport),
      writer: storyApiFromWorkerTransport(host.transport),
      dispose: () => host.dispose()
    };
  }
  const listener = await startHttpListener({ dataDir, port: 0, authStore: { stateRoot: machineDir } });
  const attach = await attachHttpServer(listener.origin, { stateRoot: machineDir });
  return {
    reader: createApi(attach.origin, undefined, attach),
    writer: createApi(attach.origin, undefined, attach),
    dispose: async () => { attach.dispose(); await listener.close(); }
  };
}
