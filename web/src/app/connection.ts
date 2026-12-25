import {
  connectWebBridge,
  type WebBridgeStatus,
  type WebBridgeStorage
} from "../../../client/web-bridge-connect.js";
import { storyApiFromWorkerTransport } from "../../../client/worker-story-api.js";
import type { StoryApi } from "../../../client/api.js";
import { createFactProposalPreference, type FactProposalPreference } from "../../../client/fact-proposal-preference.js";
import { createReadingPositionsApi } from "../../../client/reading-positions-api.js";
import { createUpdateNoticeApi } from "../../../client/update-notice-api.js";
import type { WebBridgeTransport } from "../../../client/web-bridge-transport.js";
import {
  createReadingPositionSync,
  type ReadingPositionSync
} from "../story/reading-position-sync.js";
import type { BridgeRecoveryWarning } from "../../../shared/web-bridge-protocol.js";
import { recordNotice } from "./notices.js";
import type { AppState } from "./state.js";
import type { Store } from "./store.js";
import { watchUpdateNotice } from "./update-notice.js";

/**
 * Moved here from step 2's `web/src/main.ts`: the guarded `sessionStorage`
 * adapter, `clearTokenFragment`, and `onClose`. Screens for each state live
 * in `ui/ConnectionScreens.tsx`. There is no auto-reconnect loop — only the
 * Closed overlay's Reconnect button calls `reconnect`, which re-runs
 * `connectWebBridge` from scratch (a restarted server has a new port and
 * token, so a stale connection attempt can only ever land on `locked`, never
 * silently resume).
 */
export type ConnectionState =
  | { readonly kind: "connecting" }
  | { readonly kind: "locked" }
  | { readonly kind: "failed"; readonly message: string }
  | {
      readonly kind: "connected";
      readonly status: WebBridgeStatus;
      readonly api: StoryApi;
      readonly readingPositions: ReadingPositionSync;
      readonly factProposalPreference?: FactProposalPreference;
      /** For `/api/local-model`. The demo has none. */
      readonly token?: string;
      /** The recovery banner's Dismiss: the bridge transport's own call on
       * a live connection, a no-op in the demo. */
      readonly dismissArchivedMutation: (mutationId: string) => Promise<void>;
    }
  | { readonly kind: "closed"; readonly message: string };

let everConnected = false;

/** Writes each recovery warning to the notice log, once per mutation. */
function recordRecoveryWarnings(store: Store<AppState>, warnings: readonly BridgeRecoveryWarning[]): void {
  for (const warning of warnings) {
    recordNotice(
      store,
      "recovery",
      `Recovery warning: ${warning.method} (${warning.resolution}): ${warning.error.message}`,
      warning.mutationId
    );
  }
}

/**
 * Starts one connection attempt and returns a disposer (review fix A1).
 * Disposing drops this attempt's outcome and its `onClose`/`onRecoveryWarnings`
 * callbacks on the floor from then on, and closes the transport — whether
 * the attempt already connected, or connects anyway after being disposed
 * ("late"). `<StrictMode>`'s double-invoked effect (and Fast Refresh
 * re-running `app/bootstrap.ts`'s `start()`) must never leave a second
 * bridge socket open under the first one's back — the server caps live
 * sockets at 8.
 *
 * `onConnected` runs on every successful connect this attempt makes — not
 * just the first ever (review fix A2) — so `app/bootstrap.ts` can pass
 * `() => actions.library.refresh()` once and have it also fire after a
 * Reconnect.
 */
export function connect(store: Store<AppState>, onConnected: () => void): () => void {
  let disposed = false;
  let transport: WebBridgeTransport | null = null;
  let stopUpdateNotice: (() => void) | null = null;

  void run();

  return () => {
    disposed = true;
    stopUpdateNotice?.();
    stopUpdateNotice = null;
    transport?.close();
  };

  async function run(): Promise<void> {
    if (isDemoPage()) {
      const { demoConnection } = await import("./demo-connection.js");
      if (disposed) return;
      store.set((state) => ({ ...state, connection: demoConnection() }));
      everConnected = true;
      onConnected();
      return;
    }
    const outcome = await connectWebBridge({
      location,
      storage: guardedSessionStorage(),
      clearTokenFragment: () => {
        history.replaceState(null, "", location.pathname + location.search);
      },
      fetch,
      WebSocket,
      onRecoveryWarnings: (warnings) => {
        if (disposed) return;
        store.set((state) => ({ ...state, recoveryWarnings: warnings }));
        recordRecoveryWarnings(store, warnings);
      },
      onClose: (error) => {
        if (disposed) return;
        store.set((state) => ({ ...state, connection: { kind: "closed", message: error.message } }));
        recordNotice(store, "connection", `Connection closed: ${error.message}`);
      }
    });
    if (outcome.kind === "connected") transport = outcome.transport;
    if (disposed) {
      // A late connect: nothing observed this attempt's state changes (the
      // callbacks above already no-op), so the only thing left to undo is
      // the socket itself.
      transport?.close();
      return;
    }
    if (outcome.kind === "locked") {
      store.set((state) => ({ ...state, connection: { kind: "locked" } }));
      return;
    }
    if (outcome.kind === "failed") {
      store.set((state) => ({
        ...state,
        connection: { kind: "failed", message: outcome.error.message }
      }));
      recordNotice(store, "connection", `Connection failed: ${outcome.error.message}`);
      return;
    }
    const api = storyApiFromWorkerTransport(outcome.transport);
    const readingPositions = createReadingPositionSync(createReadingPositionsApi(fetch, outcome.token));
    store.set((state) => ({
      ...state,
      connection: {
        kind: "connected",
        status: outcome.status,
        api,
        factProposalPreference: createFactProposalPreference(fetch, outcome.token),
        readingPositions,
        token: outcome.token,
        dismissArchivedMutation: (mutationId) => outcome.transport.dismissArchivedMutation(mutationId)
      },
      recoveryWarnings: outcome.recoveryWarnings
    }));
    recordRecoveryWarnings(store, outcome.recoveryWarnings);
    // Starts from the answer the connect-time `/api/status` read already
    // carried, and asks again only while the check is still running. Its
    // own keyed notice keeps a Reconnect from repeating a notice the reader
    // already saw.
    stopUpdateNotice = watchUpdateNotice({
      store,
      api: createUpdateNoticeApi(fetch, outcome.token),
      initial: outcome.status.update
    });
    if (everConnected) recordNotice(store, "connection", "Reconnected.");
    everConnected = true;
    onConnected();
  }
}

/** Re-runs `connect` after resetting to `connecting` — the Closed overlay's
 * Reconnect button, and nothing else (no auto-reconnect loop). Returns a
 * fresh disposer for the new attempt; `app/bootstrap.ts` tracks whichever
 * one is current. */
export function reconnect(store: Store<AppState>, onConnected: () => void): () => void {
  store.set((state) => ({ ...state, connection: { kind: "connecting" } }));
  return connect(store, onConnected);
}

/** `1667 web --demo` prints its address with this query
 * (`cli/src/web-command.ts`). The page then runs the demo fixture and never
 * opens the bridge. */
export function isDemoPage(): boolean {
  return new URLSearchParams(location.search).has("demo");
}

function guardedSessionStorage(): WebBridgeStorage {
  return {
    getItem: (key) => {
      try {
        return sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        sessionStorage.setItem(key, value);
      } catch {
        // Private browsing can refuse storage; the fragment already carried it.
      }
    }
  };
}
