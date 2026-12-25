import {
  startPromptTokenCountLane,
  type PromptTokenCountHost,
  type PromptTokenCountLane
} from "../../../shared/prompt-token-count-lane.js";
import { deriveContinuationRuntime, generationRouteKey } from "../../../shared/runtime-settings.js";
import type { SettingsView } from "../../../shared/settings-v2-types.js";
import { retryWhenBusy } from "../app/busy-retry.js";
import { isGenerationActive } from "../generation/state.js";
import type { AppState } from "../app/state.js";
import type { Store } from "../app/store.js";
import { catchAtBoundary, runAction } from "../app/toasts.js";
import { composeDraftOf } from "../compose/state.js";
import { effectiveFocusedPartId } from "../story/state.js";
import { promptFingerprint } from "./fingerprint.js";
import type { ProjectionInputs } from "./projection.js";

/** A typed direction is projected this long after the last keystroke, so
 * typing never recomputes the request per key. */
const TYPING_SETTLE_MS = 250;

export interface ContextActions {
  readonly refreshRuntime: (view?: SettingsView) => Promise<number | undefined>;
  /** Starts following the store; returns the disposer. */
  readonly start: () => () => void;
  readonly toggleExpanded: () => void;
  readonly setExpanded: (expanded: boolean) => void;
}

function sameStructure(left: ProjectionInputs, right: ProjectionInputs): boolean {
  return left.storyId === right.storyId
    && left.payload === right.payload
    && left.targetId === right.targetId
    && left.retakeId === right.retakeId
    && left.images === right.images
    && left.runtime === right.runtime;
}

function readInputs(state: AppState): ProjectionInputs | null {
  const { route, story, context } = state;
  if (route.kind !== "story" || story.kind !== "loaded" || story.payload.id !== route.id || context.runtime === null) return null;
  const draft = composeDraftOf(state.compose, route.id);
  const retake = draft.retake !== null && story.payload.path.some((node) => node.id === draft.retake?.nodeId)
    ? draft.retake
    : null;
  return {
    storyId: route.id,
    payload: story.payload,
    targetId: effectiveFocusedPartId(story),
    retakeId: retake?.nodeId ?? null,
    instruction: retake === null ? draft.direct : retake.text,
    images: draft.images,
    runtime: context.runtime
  };
}

export function createContextActions(store: Store<AppState>): ContextActions {
  const patch = (change: (state: AppState["context"]) => AppState["context"]): void => {
    store.set((state) => {
      const next = change(state.context);
      return next === state.context ? state : { ...state, context: next };
    });
  };

  /** Provider work owns the prompt: a stream, a summary, an Aside answer, or a story name. */
  const providerBusy = (state: AppState): boolean =>
    isGenerationActive(state.generation) || state.chapters.summaryRun !== null || state.aside.run !== null
    || state.notes.naming !== null;

  const host: PromptTokenCountHost<string> = {
    storyId: () => store.get().context.projection?.storyId ?? "",
    route: () => store.get().context.runtime?.route ?? "",
    providerBusy: () => providerBusy(store.get()),
    requestViewerOpen: () => {
      const route = store.get().route;
      return route.kind === "story" && route.page?.kind === "request";
    },
    project: () => {
      const projection = store.get().context.projection;
      return {
        messages: projection?.estimate.messages ?? [],
        identity: projection?.fingerprint ?? ""
      };
    },
    hasAnswer: () => store.get().context.count !== null,
    setAnswer: (answer) => patch((context) => ({ ...context, count: answer })),
    repaint: () => {}
  };

  let lane: PromptTokenCountLane | null = null;
  let typingTimer: ReturnType<typeof setTimeout> | null = null;
  let settled: ProjectionInputs | null = null;
  let lastConnection: unknown = null;
  let lastRouteStory: string | null = null;
  let lastBusy = false;
  let runtimeTicket = 0;
  let projectNextRequest: typeof import("./projection.js").projectNextRequest | null = null;

  const clearTyping = (): void => {
    if (typingTimer !== null) clearTimeout(typingTimer);
    typingTimer = null;
  };

  /** Keep the last meter on failure. Only a fresh read can authorize parallel takes. */
  async function refreshRuntime(current?: SettingsView): Promise<number | undefined> {
    const connection = store.get().connection;
    if (connection.kind !== "connected") return;
    const ticket = ++runtimeTicket;
    try {
      const view = current ?? await retryWhenBusy(() => connection.api.getSettings());
      if (ticket !== runtimeTicket || store.get().connection !== connection) return;
      const runtime = deriveContinuationRuntime(view, false);
      const route = generationRouteKey(view.effectiveProse);
      patch((context) => {
        const previous = context.runtime;
        // The same settings keep the same object, so nothing is projected again.
        if (previous !== null && previous.route === route && JSON.stringify(previous.runtime) === JSON.stringify(runtime)) {
          return context;
        }
        return { ...context, runtime: { runtime, route } };
      });
      return runtime.proseSlots;
    } catch {
      // A failed read keeps what the meter had.
    }
  }

  /** The request builder is large, and only the meter, the Facts and the request
   * page show its result. It downloads when a story opens, not with the first load. */
  async function loadProjection(): Promise<void> {
    if (projectNextRequest !== null) return;
    await catchAtBoundary(() => runAction(store, "Context meter", async () => {
      ({ projectNextRequest } = await import("./projection.js"));
    }));
    if (lane !== null) onStoreChange();
  }

  /** Projects the settled inputs (once per distinct input) and tells the lane. */
  function settle(): void {
    clearTyping();
    const state = store.get();
    const busy = providerBusy(state);
    // Set before the store changes: the change calls back into `onStoreChange`.
    lastBusy = busy;
    if (!busy) {
      const inputs = readInputs(state);
      if (inputs !== null && projectNextRequest !== null) {
        settled = inputs;
        const projection = projectNextRequest(inputs);
        patch((context) => ({ ...context, projection }));
      }
    }
    lane?.notify();
  }

  const onStoreChange = (): void => {
    const state = store.get();
    // A new connection or a new story reads the settings again: the writer may
    // have changed them in Settings or in another tab since.
    const routeStory = state.route.kind === "story" ? state.route.id : null;
    if (state.connection.kind === "connected" && routeStory !== null
      && (state.connection !== lastConnection || routeStory !== lastRouteStory)) {
      lastConnection = state.connection;
      lastRouteStory = routeStory;
      void refreshRuntime();
      void loadProjection();
    }
    if (routeStory === null) lastRouteStory = null;

    const busy = providerBusy(state);
    if (busy !== lastBusy) {
      settle();
      return;
    }
    if (busy) return;
    const inputs = readInputs(state);
    if (inputs === null) return;
    if (settled === null || !sameStructure(settled, inputs)) {
      settle();
      return;
    }
    // Only the typed direction moved: wait for a pause.
    clearTyping();
    if (settled.instruction !== inputs.instruction) typingTimer = setTimeout(settle, TYPING_SETTLE_MS);
  };

  return {
    refreshRuntime,
    start: () => {
      lane = startPromptTokenCountLane({
        host,
        api: {
          countPromptTokens: (messages, signal) => {
            const connection = store.get().connection;
            if (connection.kind !== "connected") return Promise.reject(new Error("1667 web: not connected"));
            return connection.api.countPromptTokens(messages, signal);
          }
        },
        fingerprint: promptFingerprint,
        debounceMs: 0
      });
      const unsubscribe = store.subscribe(onStoreChange);
      onStoreChange();
      return () => {
        unsubscribe();
        clearTyping();
        lane?.dispose();
        lane = null;
      };
    },
    toggleExpanded: () => patch((context) => ({ ...context, expanded: !context.expanded })),
    setExpanded: (expanded) => patch((context) => (context.expanded === expanded ? context : { ...context, expanded }))
  };
}
