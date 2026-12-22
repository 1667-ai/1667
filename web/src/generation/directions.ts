import { ApiFailureError, apiErrorCode, isContextRejection } from "../../../client/api-error.js";
import { selectedAdvisorTake } from "../../../client/fact-state-review.js";
import { sameAdvisorLine, writeDirections, type DirectionChoice } from "../../../shared/story-advisors.js";
import { DEFAULT_INSTRUCTION } from "../../../shared/continuation-plan.js";
import { storyAggregateVersionIsAtLeast } from "../../../shared/story-aggregate-version.js";
import type { StoryPayload } from "../../../shared/types.js";
import { recordNotice } from "../app/notices.js";
import { isStoryPage } from "../app/router.js";
import { runBusyToast } from "../app/run-lock.js";
import type { AppState } from "../app/state.js";
import type { Store } from "../app/store.js";
import { errorMessage, pushToast } from "../app/toasts.js";
import { effectiveFocusedPartId } from "../story/state.js";
import { generationEditorRefusal } from "../story/part-policy.js";
import type { GenerationActions } from "./actions.js";

export interface DirectionDraft {
  readonly parentId: string | null;
  readonly reviewedVersion: StoryPayload["aggregateVersion"];
  /** After a partial batch, continue beside the last completed take. */
  readonly retakeOf?: string;
  readonly pendingGenId?: string;
  readonly pendingIndex?: number;
  readonly pendingInitial?: readonly string[];
  readonly pendingReview?: StoryPayload;
  readonly interrupted?: boolean;
  readonly inactive?: boolean;
  readonly initial: readonly string[];
  readonly choices: readonly DirectionChoice[] | null;
}

export interface DirectionSession extends DirectionDraft {
  readonly payload: StoryPayload;
  readonly error?: string;
}

function suggestionError(error: unknown): string {
  if (!(error instanceof ApiFailureError)) return errorMessage(error);
  switch (error.timeout) {
    case "provider-response-header":
      return "The model server did not respond in time. Wait for it to be ready, or increase Header timeout in Advanced settings.";
    case "provider-idle":
      return "The model stopped responding. Check the server or increase Idle timeout in Advanced settings.";
    // provider-sse.ts uses the total deadline while waiting for the first token.
    case "provider-total":
    case "provider-first-token":
      return "The model ran out of time. To allow more time, increase Total timeout in Advanced settings.";
    default:
      return error.message;
  }
}

function sameSnapshot(before: DirectionDraft, after: StoryPayload): boolean {
  const a = before.reviewedVersion;
  const b = after.aggregateVersion;
  if (a === b) return true;
  return a !== undefined && b !== undefined
    && storyAggregateVersionIsAtLeast(a, b) && storyAggregateVersionIsAtLeast(b, a);
}

export function createDirectionActions(
  store: Store<AppState>, generation: GenerationActions, reload: (id: string) => Promise<void>,
  suggestFacts: (payload: StoryPayload, genId: string) => Promise<void>,
  refreshRuntime?: () => Promise<number | undefined>
) {
  let pending: AbortController | null = null;
  let submitting = false;

  function onStory(storyId: string): boolean {
    const { route } = store.get();
    return route.kind === "story" && route.id === storyId;
  }

  store.subscribe(() => {
    const { directions, directionDrafts, route, story, generation, connection } = store.get();
    if (directions?.pendingGenId && directions.pendingIndex !== undefined && story.kind === "loaded"
      && story.payload.id === directions.payload.id) {
      const leaf = story.payload.path.at(-1);
      if (leaf?.genId === directions.pendingGenId && leaf.parentId === directions.parentId) {
        const { pendingGenId, pendingIndex, pendingReview, pendingInitial, ...rest } = directions;
        const inactive = pendingReview && !sameAdvisorLine(pendingReview, story.payload, directions.parentId);
        const initial = pendingInitial ?? rest.initial.map((text, i) => i === pendingIndex ? leaf.instruction : text);
        store.set((state) => ({ ...state, directions: { ...rest, initial, inactive, retakeOf: leaf.id,
          reviewedVersion: story.payload.aggregateVersion, payload: story.payload } }));
        return;
      }
    }
    if (directions?.choices === null && (!isStoryPage(route) || route.id !== directions.payload.id)) return close();
    if (directions && !onStory(directions.payload.id)) {
      const { payload, ...draft } = directions;
      store.set((state) => ({ ...state, directions: null, directionDrafts: { ...directionDrafts, [payload.id]: draft } }));
      return;
    }
    if (submitting || directions || generation.kind !== "idle" || connection.kind !== "connected"
      || route.kind !== "story" || story.kind !== "loaded" || story.payload.id !== route.id) return;
    if (!Object.hasOwn(directionDrafts, route.id)) return;
    const saved = directionDrafts[route.id]!;
    const { [route.id]: _, ...rest } = directionDrafts;
    store.set((state) => ({ ...state, directionDrafts: rest, directions: { ...saved, payload: story.payload } }));
  });

  function close(): void {
    pending?.abort();
    pending = null;
    store.set((state) => ({ ...state, directions: null }));
  }

  async function suggest(): Promise<void> {
    const state = store.get();
    const { story, route, connection, directions } = state;
    if (!isStoryPage(route) || story.kind !== "loaded" || story.payload.id !== route.id
      || connection.kind !== "connected") return;
    // Retry owns this dialog. Keep every other run lock in force.
    const retry = directions?.error ? directions : null;
    const busy = runBusyToast(retry ? { ...state, directions: null } : state, route.id);
    if (busy !== null) {
      pushToast(store, busy);
      return;
    }
    const parentId = retry ? retry.parentId : effectiveFocusedPartId(story);
    // A direction is always a new take, even at the end of the line.
    const refusal = generationEditorRefusal(store.get(), { focusedPartId: parentId, instruction: DEFAULT_INSTRUCTION });
    if (refusal) {
      pushToast(store, refusal);
      return;
    }
    const controller = new AbortController();
    pending = controller;
    const payload = retry?.payload ?? story.payload;
    const session = { parentId, payload, reviewedVersion: payload.aggregateVersion, choices: null, initial: [] };
    store.set((state) => ({ ...state, directions: session }));
    try {
      const results = await connection.api.suggestDirections(route.id, parentId, controller.signal, session.reviewedVersion);
      if (pending !== controller || store.get().directions !== session) return;
      pending = null;
      const choices = results.map((item) => ({ ...item, selected: false }));
      const initial = choices.map((item) => item.direction);
      store.set((state) => ({ ...state, directions: { ...session, choices, initial } }));
    } catch (error) {
      if (pending !== controller || store.get().directions !== session) return;
      pending = null;
      if (apiErrorCode(error) === "revision_conflict") {
        close();
        await reload(route.id);
        pushToast(store, errorMessage(error));
        return;
      }
      const message = suggestionError(error);
      if (isContextRejection(error)) void refreshRuntime?.();
      store.set((state) => ({ ...state, directions: { ...session, error: message } }));
      recordNotice(store, "toast", errorMessage(error));
    }
  }

  function change(index: number, patch: { direction?: string; selected?: boolean }): void {
    store.set((state) => {
      const session = state.directions;
      if (!session?.choices) return state;
      const choices = session.choices.map((item, i) => i === index ? { ...item, ...patch } : item);
      return { ...state, directions: { ...session, choices } };
    });
  }

  async function submit(): Promise<void> {
    const { story, route, directions, connection } = store.get();
    if (submitting || !directions?.choices || directions.inactive) return;
    const choices = directions.choices;
    const selected = choices.filter((choice) => choice.selected);
    if (!selected.length || selected.some((choice) => !choice.direction.trim())) return;
    const retakeOf = directions.retakeOf;
    const sibling = story.kind === "loaded" && retakeOf !== undefined
      ? story.payload.path.find((part) => part.id === retakeOf) ?? null
      : null;
    if (route.kind !== "story" || story.kind !== "loaded" || route.id !== story.payload.id
      || (!sameSnapshot(directions, story.payload)
        && !(directions.pendingReview && sameAdvisorLine(directions.pendingReview, story.payload)))
      || (retakeOf !== undefined && sibling?.parentId !== directions.parentId)) {
      store.set((state) => ({ ...state, directions: { ...directions, inactive: true } }));
      pushToast(store, "Story changed. Copy your edits and ask the advisors again.");
      return;
    }
    if (connection.kind !== "connected") {
      pushToast(store, "Reconnect to continue.");
      return;
    }
    let slots: number | undefined;
    if (selected.length > 1) {
      submitting = true;
      try {
        slots = await refreshRuntime?.();
      } finally {
        submitting = false;
      }
      const current = store.get();
      if (current.directions !== directions || current.connection !== connection || current.story !== story) return;
    }
    const { parentId } = directions;
    let reviewed = story.payload;
    let completed: StoryPayload | undefined;
    let initial = directions.initial;
    let pendingInitial: readonly string[] | undefined;
    let reviewedVersion = reviewed.aggregateVersion;
    let recover: DirectionDraft | null = null;
    submitting = true;
    try {
      const retry = await writeDirections(choices, parentId, sibling, async (instruction, previous, index, preceding) => {
        // Keep the edits available for Copy while the provider is working.
        // A request already sent may have landed. Never preselect it for a retry.
        const batch = { parentId, initial, reviewedVersion, ...(previous && { retakeOf: previous.id }),
          choices: choices.map((item, i) => i <= index ? { ...item, selected: false } : item) };
        store.set((state) => ({ ...state, directions: null,
          directionDrafts: { ...state.directionDrafts, [route.id]: batch } }));
        const result = await generation.continue({
          instruction, deferFactReview: true, ...(previous ? { retakeOf: previous.id } : { parentId }),
          ...(preceding && { advisorDirections: preceding, reviewedVersion: reviewed.aggregateVersion })
        });
        const current = store.get();
        if (result.kind === "failed" && current.story.kind === "loaded"
          && current.story.payload.id === route.id && !sameAdvisorLine(reviewed, current.story.payload)) {
          recover = { ...batch, inactive: true, choices: choices.map((item, i) =>
            i < index && !preceding ? { ...item, selected: false } : item) };
          return { kind: "stopped" };
        }
        const pendingGroup = preceding && result.kind === "uncertain" && result.partial === false;
        if ("part" in result || result.kind === "inactive" || pendingGroup) {
          const complete = pendingGroup || result.kind === "written" || (result.kind === "inactive" && !result.partial);
          const submitted = initial.map((text, i) => i === index || (preceding && complete && i < index && choices[i]!.selected)
            ? choices[i]!.direction : text);
          if (pendingGroup) pendingInitial = submitted;
          else initial = submitted;
        }
        if (!("part" in result)) return result;
        // The story may be off screen. Validate the returned context before
        // using its revision to resume the remaining directions.
        if (!sameAdvisorLine(reviewed, result.payload, parentId)) return { kind: "inactive", partial: result.kind === "partial" };
        completed = result.kind === "written" ? result.payload : undefined;
        reviewedVersion = result.payload.aggregateVersion;
        if (current.connection !== connection || !onStory(route.id)
          || current.story.kind !== "loaded" || current.story.payload.id !== route.id
          || current.story.payload.path.at(-1)?.id !== result.part.id) {
          const unfinished = result.kind === "partial" && preceding
            ? choices.map((item, i) => i === index ? { ...item, selected: false } : item)
            : batch.choices;
          if (unfinished.some((item) => item.selected)) {
            recover = { ...batch, choices: unfinished, initial, reviewedVersion, interrupted: true, retakeOf: result.part.id };
          }
          return { kind: "stopped" };
        }
        if (current.story.payload !== result.payload
          && !sameAdvisorLine(reviewed, current.story.payload, parentId)) return { kind: "inactive", partial: result.kind === "partial" };
        reviewed = current.story.payload;
        return result;
      }, slots);
      if (retry) {
        // A refusal can advance the revision while the writer is elsewhere.
        // Reconcile against the last reviewed line when the story reopens.
        recover = { parentId, initial, reviewedVersion, pendingReview: reviewed, choices: retry.choices,
          ...(retry.inactive && { inactive: true }),
          ...(retry.sibling && { retakeOf: retry.sibling.id }),
          ...(retry.pendingGenId && { interrupted: true, pendingGenId: retry.pendingGenId,
            pendingIndex: retry.pendingIndex, pendingInitial }) };
      }
      const current = store.get();
      // The generation's recovery reload only updates the visible story.
      // A refused sibling can also advance the revision in the background.
      const selectedStory = onStory(route.id) && current.story.kind === "loaded" && current.story.payload.id === route.id
        ? current.story.payload
        : completed && retry && current.connection === connection
          ? await connection.api.loadStory(route.id).catch(() => undefined)
          : completed;
      if (store.get().connection === connection && selectedStory) {
        const take = selectedAdvisorTake(completed, selectedStory);
        if (take?.genId) void suggestFacts(selectedStory, take.genId);
      }
    } finally {
      submitting = false;
      store.set((state) => {
        const drafts = { ...state.directionDrafts };
        if (recover) drafts[route.id] = recover;
        else delete drafts[route.id];
        return { ...state, directionDrafts: drafts };
      });
    }
  }

  return { suggest, close, change, submit };
}
