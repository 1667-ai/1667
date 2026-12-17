import { isDeepStrictEqual } from "node:util";
import {
  proposalTarget, proposalVersion, reviewFactStateProposals, type ProposedChange
} from "../../client/fact-state-review.js";
import type { StoryPayload } from "../../shared/types.js";
import type { ActionContext } from "./action-context.js";
import type { ActionRunner } from "./action-runtime.js";
import { textHash } from "./api.js";
import type { AppSource } from "./app.js";
import type { ResolvedKey } from "./keys.js";
import { recordNotice } from "./notice-log.js";
import { factSuggestionPages } from "./screens/fact-suggestions-panel.js";
import type { RuntimeState } from "./state.js";
import { adoptSameStoryPayload } from "./story-adoption.js";

export interface FactSuggestions {
  enabled: boolean | null;
  busy: boolean;
  checking: number;
  failure: string | null;
  changes: ProposedChange[];
  cursor: number;
  page: number;
  returnMode: "NAV" | "COMPOSE" | "MAP";
}

function suggestionsFor(stories: Map<string, FactSuggestions>, storyId: string): FactSuggestions {
  let review = stories.get(storyId);
  if (!review) {
    review = { enabled: null, busy: false, checking: 0, failure: null, changes: [], cursor: 0, page: 0, returnMode: "NAV" };
    stories.set(storyId, review);
  }
  return review;
}

/** Start the utility read only after the generation has committed and
 * released the writer's action slot. A late reply stays with its story. */
export function requestFactSuggestions(
  state: RuntimeState,
  source: AppSource,
  payload: StoryPayload,
  take: StoryPayload["path"][number] | undefined,
  backend: ActionRunner,
  repaint: () => void
): void {
  const preference = source.factProposalPreference;
  const expectedAggregateVersion = proposalVersion(payload);
  if (state.renderOnce || !expectedAggregateVersion) return;
  if (!state.factSuggestions || !preference || !source.api.suggestFactStates || !source.api.createFactState) return;
  if (!take || take.role === "summary" || !payload.facts.length) return;
  if (take.genId === undefined && take.updatedAt !== undefined) return;
  const storyId = payload.id;
  const request = { storyId, genId: take.genId ?? null, partId: take.id };
  const review = suggestionsFor(state.factSuggestions, storyId);
  const retained = () => state.factSuggestions?.get(storyId) === review;
  const notify = (message: string) => {
    if (state.payload.id === storyId && state.toast === null && state.mode !== "FACT-SUGGESTIONS") {
      state.toast = message;
    } else {
      recordNotice(state.notices, "toast", payload.title + " · " + message);
    }
  };
  backend.runWhenIdle("fact-suggestions:" + (take.genId ?? take.id), async (ownsRequest) => {
    const isCurrent = () => ownsRequest() && retained();
    try {
      if (!await preference(storyId) || !isCurrent()) return;
      const expectedTextHash = await textHash(take.text);
      if (!isCurrent()) return;
      // A batch of advisor directions can select a later sibling before
      // this request gets the idle slot. Only the last version can succeed.
      if (state.payload.id === storyId && !isDeepStrictEqual(state.payload.aggregateVersion, expectedAggregateVersion)) return;
      review.failure = null;
      review.checking++;
      state.factSuggestionRequestsInFlight = (state.factSuggestionRequestsInFlight ?? 0) + 1;
      try {
        repaint();
        const proposals = await source.api.suggestFactStates!({ ...request, expectedTextHash, expectedAggregateVersion });
        if (!isCurrent()) return;
        const changes = reviewFactStateProposals(payload, request, proposals);
        if (!changes.length) return;
        review.changes.push(...changes);
        notify("New Fact State suggestions · Shift+S in NAV to review");
      } finally {
        review.checking--;
        state.factSuggestionRequestsInFlight--;
      }
    } catch (error) {
      if (!isCurrent()) return;
      review.failure = "Fact State suggestions failed · " + (error instanceof Error ? error.message : String(error));
      notify(review.failure);
    } finally {
      if (isCurrent()) repaint();
    }
  }, retained);
}

export async function openFactSuggestions(state: RuntimeState, source: AppSource): Promise<void> {
  const preference = source.factProposalPreference;
  if (!state.factSuggestions || !preference || !source.api.suggestFactStates || !source.api.createFactState) {
    state.toast = "Fact State suggestions unavailable";
    return;
  }
  const storyId = state.payload.id;
  const review = suggestionsFor(state.factSuggestions, storyId);
  if (state.mode !== "FACT-SUGGESTIONS") {
    review.returnMode = state.mode === "MAP" || state.mode === "COMPOSE" ? state.mode : "NAV";
  }
  state.mode = "FACT-SUGGESTIONS";
  if (review.busy) return;
  review.busy = true;
  try {
    review.enabled = await preference(storyId);
  } catch {
    review.enabled = null;
    if (state.payload.id === storyId) state.toast = "Could not read the Fact State suggestion setting";
  } finally {
    review.busy = false;
  }
}

export async function factSuggestionAction(
  { action }: ResolvedKey, state: RuntimeState, source: AppSource, context: ActionContext
): Promise<void> {
  const storyId = state.payload.id;
  const review = state.factSuggestions?.get(storyId);
  if (!review) return;
  if (action === "cancel") {
    review.failure = null;
    state.mode = review.returnMode === "MAP" && state.map === null ? "NAV" : review.returnMode;
    return;
  }
  if (review.busy) return;
  if (action === "toggle-suggestions" && source.factProposalPreference && review.enabled !== null) {
    review.busy = true;
    try {
      review.enabled = await source.factProposalPreference(storyId, !review.enabled);
    } catch {
      if (state.payload.id === storyId) state.toast = "Could not save the Fact State suggestion setting";
    } finally {
      review.busy = false;
    }
    return;
  }
  if (action === "scroll-up" || action === "scroll-down") {
    const { width, height } = context.renderer ?? { width: 80, height: 24 };
    const { page, count } = factSuggestionPages(review, state.payload, width, height);
    review.page = Math.max(0, Math.min(count - 1, page + (action === "scroll-up" ? -1 : 1)));
    return;
  }
  const change = review.changes[review.cursor];
  if (!change) return;
  if (action === "focus-next" || action === "focus-previous") {
    review.cursor = Math.max(0, Math.min(review.changes.length - 1, review.cursor + (action === "focus-next" ? 1 : -1)));
    review.page = 0;
    return;
  }
  const dismiss = () => {
    review.changes.splice(review.cursor, 1);
    review.cursor = Math.max(0, Math.min(review.cursor, review.changes.length - 1));
    review.page = 0;
  };
  if (action === "reject-suggestion") dismiss();
  if (action !== "accept-suggestion" || !source.api.createFactState) return;
  // The catalog can advance the client's cached version without changing
  // the displayed prose. Save only against the revision the writer reviewed.
  const reviewed = state.payload;
  const target = proposalTarget(reviewed, change);
  if (!target) {
    state.toast = "This Fact State suggestion is out of date";
    return;
  }
  await context.backend.run("saving Fact State", async (task) => {
    const report = (message: string) => {
      if (task.interactionCurrent()) state.toast = message;
      else if (task.owns()) recordNotice(state.notices, "toast", reviewed.title + " · " + message);
    };
    review.busy = true;
    try {
      const updated = await source.api.createFactState!(storyId, change.factId, {
        text: change.text, anchorPartId: change.partId
      }, target.reviewedVersion);
      if (!task.storyCurrent()) return;
      adoptSameStoryPayload(state, updated, context.cache);
      dismiss();
      report("Fact State saved at part " + target.partNumber);
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
    } finally {
      review.busy = false;
    }
  });
}
