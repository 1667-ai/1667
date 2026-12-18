import { apiErrorCode } from "../../../client/api-error.js";
import {
  MERGE_UNCONFIRMED, NEED_SIBLINGS, sameTakeReview, siblingTakes, SYNTHESIS_DIRECTION,
  type TakeComparison, type TakeMerge, type TakePair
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

const STALE_REVIEW = {
  stale: true, pending: undefined, comparison: undefined,
  error: "Story changed. Copy your instruction and select the takes again."
} as const;

export interface TakeMergeSession extends TakeMerge {
  readonly payload: StoryPayload;
  readonly focusedId: string;
  readonly instruction: string;
  readonly comparison?: TakeComparison;
  readonly pending?: "compare" | "write";
  readonly pendingGenId?: string;
  readonly stale?: true;
  readonly error?: string;
}

/** A confirmed retry may land on an inactive line. An empty Stop can only
 * retry its reload, so retain the draft unless the generation is present. */
export function settleMergeRetry(state: AppState, genId: string, payload: StoryPayload, saved: boolean): AppState {
  const active = state.takeMerge?.pendingGenId === genId;
  const draft = active ? state.takeMerge : state.mergeDrafts[payload.id];
  if (!draft || draft.pendingGenId !== genId || draft.payload.id !== payload.id) return state;
  const confirmed = saved || payload.path.some((part) => part.genId === genId);
  const next = confirmed ? null : sameTakeReview(draft.payload, payload)
    ? { ...draft, payload, pendingGenId: undefined, error: undefined }
    : { ...draft, ...STALE_REVIEW, pendingGenId: undefined };
  if (active) return { ...state, takeMerge: next };
  const { [payload.id]: previous, ...rest } = state.mergeDrafts;
  return { ...state, mergeDrafts: next ? { ...rest, [payload.id]: next } : rest };
}

export function createTakeMergeActions(
  store: Store<AppState>, generation: GenerationActions, reload: (id: string) => Promise<void>
) {
  let pending: AbortController | null = null;

  store.subscribe(() => {
    const { takeMerge, route, story, mergeDrafts } = store.get();
    const storyId = isStoryPage(route) ? route.id : null;
    if (takeMerge && takeMerge.payload.id !== storyId && takeMerge.pending !== "write") {
      pending?.abort();
      pending = null;
      const saved = takeMerge.instruction.trim() || takeMerge.pendingGenId || takeMerge.comparison || takeMerge.mode === "synthesize"
        ? { ...mergeDrafts, [takeMerge.payload.id]: { ...takeMerge, pending: undefined } } : mergeDrafts;
      store.set((state) => ({ ...state, takeMerge: null, mergeDrafts: saved }));
      return;
    }
    if (!storyId || story.kind !== "loaded" || story.payload.id !== storyId) return;
    if (!takeMerge && Object.hasOwn(mergeDrafts, storyId)) {
      const { [storyId]: draft, ...rest } = mergeDrafts;
      const restored = sameTakeReview(draft!.payload, story.payload) ? { ...draft!, payload: story.payload } : draft!;
      store.set((state) => ({ ...state, takeMerge: restored, mergeDrafts: rest }));
    } else if (takeMerge?.pendingGenId && story.payload.path.some((part) => part.genId === takeMerge.pendingGenId)) {
      close();
    } else if (takeMerge && !takeMerge.stale && takeMerge.pending !== "write"
      && !sameTakeReview(takeMerge.payload, story.payload)) {
      pending?.abort();
      pending = null;
      update(takeMerge.pendingGenId ? { ...STALE_REVIEW, error: MERGE_UNCONFIRMED } : STALE_REVIEW);
    }
  });

  function open() {
    const state = store.get();
    const { story, route, connection } = state;
    if (state.takeMerge || !isStoryPage(route) || story.kind !== "loaded" || story.payload.id !== route.id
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
    if (!session || session.pending || session.pendingGenId || session.stale) return;
    const other = side === "takeA" ? "takeB" : "takeA";
    update({
      [side]: id, [other]: session[other] === id ? session[side] : session[other],
      comparison: undefined, error: undefined
    });
  }

  async function run(action: "compare" | "write") {
    const { story, connection, takeMerge: session } = store.get();
    if (!session || session.pending || session.pendingGenId || session.stale || connection.kind !== "connected") return;
    if (story.kind !== "loaded" || !sameTakeReview(session.payload, story.payload)) {
      return update(STALE_REVIEW);
    }
    const { takeA, takeB, mode, payload, focusedId } = session;
    const busy = runBusyToast(store.get(), payload.id);
    if (busy) return update({ error: busy });
    if (action === "compare") {
      const controller = new AbortController();
      pending = controller;
      const current = () => pending === controller;
      update({ pending: action, error: undefined });
      try {
        const comparison = await connection.api.compareTakes(payload.id, { takeA, takeB }, controller.signal, payload.aggregateVersion);
        if (current()) update({ comparison });
      } catch (error) {
        if (current() && apiErrorCode(error) === "revision_conflict") {
          await reload(payload.id);
          const latest = store.get().story;
          if (current() && latest.kind === "loaded" && sameTakeReview(payload, latest.payload)) {
            update({ payload: latest.payload, comparison: undefined, error: "Story refreshed. Select Compare again." });
            return;
          }
        }
        if (current()) update({ error: errorMessage(error), comparison: undefined });
      } finally {
        if (current()) {
          pending = null;
          update({ pending: undefined });
        }
      }
      return;
    }
    const instruction = mode === "merge" ? session.instruction.trim() : SYNTHESIS_DIRECTION;
    if (!instruction) return;
    update({ pending: action, error: undefined });
    const result = await generation.continue({
      instruction, retakeOf: focusedId, merge: { takeA, takeB, mode }, reviewedVersion: payload.aggregateVersion
    });
    if (store.get().takeMerge?.payload !== payload) return;
    const current = store.get().story;
    if (result.kind === "uncertain") {
      update({ pending: undefined, pendingGenId: result.genId, error: MERGE_UNCONFIRMED });
    } else if (result.kind === "failed" || result.kind === "stopped") {
      // Stop can settle while a different story is on screen.
      const stoppedPayload = result.kind === "stopped" ? result.payload : undefined;
      const latest = current.kind === "loaded" && current.payload.id === payload.id ? current.payload : stoppedPayload ?? payload;
      const error = result.kind === "failed" ? result.message : undefined;
      update(sameTakeReview(payload, latest) ? { payload: latest, pending: undefined, error } : STALE_REVIEW);
    } else close();
  }

  return { open, close, select, run, change: (patch: Partial<Pick<TakeMergeSession, "instruction" | "mode">>) => update(patch) };
}
