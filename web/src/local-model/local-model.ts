import { useEffect } from "react";
import { callLocalModel } from "../../../client/local-model-api.js";
import type { LocalModelCommand, LocalModelStatus } from "../../../shared/local-model.js";
import type { AppActions } from "../app/actions.js";
import { useAppContext } from "../app/context.js";
import type { AppState } from "../app/state.js";
import { createStore, useStore, type Store } from "../app/store.js";
import { errorMessage, pushToast } from "../app/toasts.js";

/**
 * The page's view of the model that 1667 runs by itself. The status lives
 * outside the views: a download takes minutes, so the writer leaves the
 * settings, and the page must still put the finished model in the settings.
 */
const POLL_MS = 1_000;
const MOVING = new Set<LocalModelStatus["phase"]["kind"]>(["checking", "downloading", "starting"]);

const cell = createStore<LocalModelStatus | null>(null);
let polling = false;

interface App {
  readonly store: Store<AppState>;
  readonly actions: AppActions;
}

export function useLocalModel(): {
  readonly status: LocalModelStatus | null;
  readonly send: (command: LocalModelCommand) => void;
} {
  const app = useAppContext();
  const status = useStore(cell, (state) => state);
  const connected = useStore(app.store, (state) => state.connection.kind === "connected");
  useEffect(() => { if (connected) void follow(app); }, [app, connected]);
  return { status, send: (command) => { void follow(app, command); } };
}

/** Sends a command, if any, then reads the status until nothing moves. */
async function follow(app: App, command?: LocalModelCommand): Promise<void> {
  try {
    await read(app, command);
    if (polling) return;
    polling = true;
    try {
      while (MOVING.has(cell.get()?.phase.kind ?? "off")) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        await read(app);
      }
    } finally {
      polling = false;
    }
    const phase = cell.get()?.phase;
    if (phase?.kind !== "ready" || !phase.connect) return;
    const { connectLocalModel } = await import("./connect.js");
    await connectLocalModel(app.store, app.actions, phase.endpoint);
    await read(app, { action: "connected" });
  } catch (error) {
    // The connection screens report a server that went away.
    if (app.store.get().connection.kind === "connected") {
      pushToast(app.store, `The model on this computer: ${errorMessage(error)}`);
    }
  }
}

async function read(app: App, command?: LocalModelCommand): Promise<void> {
  const { connection } = app.store.get();
  if (connection.kind !== "connected" || connection.token === undefined) return;
  const status = await callLocalModel(fetch, connection.token, command);
  cell.set(() => status);
}

/** One line for work that runs now, or null. */
export function phaseText({ phase, choices }: LocalModelStatus): string | null {
  if (phase.kind === "checking") return "1667 looks at this computer.";
  if (phase.kind === "starting") return "The model starts.";
  if (phase.kind !== "downloading") return null;
  const name = choices.find((choice) => choice.id === phase.modelId)?.name ?? "The model";
  return `${name} downloads: ${Math.floor(100 * phase.receivedBytes / phase.totalBytes)}%.`;
}
