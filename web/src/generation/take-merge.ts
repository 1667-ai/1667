import { apiErrorCode } from "../../../client/api-error.js";
import {
  NEED_SIBLINGS, sameTakeReview, siblingTakes, SYNTHESIS_DIRECTION, type TakeComparison, type TakeMerge, type TakePair
} from "../../../shared/take-merge.js";
import type { StoryPayload } from "../../../shared/types.js";
import { isStoryPage } from "../app/router.js";
import { runBusyToast } from "../app/run-lock.js";
import type { AppState } from "../app/state.js";
import type { Store } from "../app/store.js";
import { errorMessage, pushToast } from "../app/toasts.js";
import { generationEditorRefusal } from "../story/part-policy.js";
import { effectiveFocusedPartId } from "../story/state.js";
import type { GenerationActions } from "./actions.js";

export interface TakeMergeSession extends TakeMerge {
  readonly payload: StoryPayload;
  readonly focusedId: string;
  readonly instruction: string;
  readonly comparison?: TakeComparison;
  readonly pending?: "compare" | "write";
  readonly error?: string;
}

export function createTakeMergeActions(
  store: Store<AppState>, generation: GenerationActions, reload: (id: string) => Promise<void>
) {
  let pending: AbortController | null = null;

  function open() {
    const state = store.get();
    const { story, route, connection } = state;
    if (!isStoryPage(route) || story.kind !== "loaded" || story.payload.id !== route.id
      || connection.kind !== "connected") return;
    const focusedId = effectiveFocusedPartId(story);
    const takes = siblingTakes(story.payload, focusedId);
    if (!focusedId || takes.length < 2 || !takes.some((part) => part.id === focusedId)) {
      return pushToast(store, NEED_SIBLINGS);
    }
    const refusal = runBusyToast(state, route.id) ?? generationEditorRefusal(state, {
      focusedPartId: focusedId, retakeOf: focusedId, instruction: SYNTHESIS_DIRECTION
    });
    if (refusal) return pushToast(store, refusal);
    const takeB = takes.find((take) => take.id !== focusedId)!.id;
    store.set((current) => ({ ...current, takeMerge: {
      payload: story.payload, focusedId, takeA: focusedId, takeB, mode: "merge", instruction: ""
    } }));
  }

  function close() {
    pending?.abort();
    pending = null;
    store.set((state) => ({ ...state, takeMerge: null }));
  }

  function update(patch: Partial<TakeMergeSession>) {
    store.set((state) => state.takeMerge ? { ...state, takeMerge: { ...state.takeMerge, ...patch } } : state);
  }

  function select(side: keyof TakePair, id: string) {
    const session = store.get().takeMerge;
    if (!session || session.pending) return;
    const other = side === "takeA" ? "takeB" : "takeA";
    update({
      [side]: id, [other]: session[other] === id ? session[side] : session[other],
      comparison: undefined, error: undefined
    });
  }

  async function run(action: "compare" | "write") {
    const { story, connection, takeMerge: session } = store.get();
    if (!session || session.pending || connection.kind !== "connected") return;
    if (story.kind !== "loaded" || !sameTakeReview(session.payload, story.payload)) {
      return update({ error: "Story changed. Copy your instruction and select the takes again." });
    }
    const { takeA, takeB, mode, payload, focusedId } = session;
    if (action === "compare") {
      const controller = new AbortController();
      pending = controller;
      update({ pending: action, error: undefined });
      try {
        const comparison = await connection.api.compareTakes(payload.id, { takeA, takeB }, controller.signal, story.payload.aggregateVersion);
        if (!controller.signal.aborted) update({ comparison });
      } catch (error) {
        if (!controller.signal.aborted && apiErrorCode(error) === "revision_conflict") await reload(payload.id);
        if (!controller.signal.aborted) update({ error: errorMessage(error) });
      } finally {
        if (pending === controller) {
          pending = null;
          update({ pending: undefined });
        }
      }
      return;
    }
    const instruction = mode === "merge" ? session.instruction.trim() : SYNTHESIS_DIRECTION;
    if (!instruction) return;
    update({ pending: action, error: undefined });
    const result = await generation.continue({ instruction, retakeOf: focusedId, merge: { takeA, takeB, mode } });
    if (store.get().takeMerge?.payload !== payload) return;
    const current = store.get().story;
    const unchanged = current.kind === "loaded" && sameTakeReview(payload, current.payload);
    if (result.kind === "failed" || (result.kind === "stopped" && unchanged)) {
      update({ pending: undefined, ...(!unchanged && {
        comparison: undefined, error: "Story changed. Copy your instruction and select the takes again."
      }) });
    } else close();
  }

  return { open, close, select, run, change: (patch: Partial<Pick<TakeMergeSession, "instruction" | "mode">>) => update(patch) };
}
