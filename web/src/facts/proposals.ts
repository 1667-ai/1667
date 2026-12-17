import { resolveFactState } from "../../../shared/fact-state.js";
import type { FactStateProposal, FactStateProposalRequest } from "../../../shared/fact-state-proposals.js";
import { factName } from "../../../shared/fact-view.js";
import type { StoryPayload } from "../../../shared/types.js";
import { isStoryPage } from "../app/router.js";
import type { AppState } from "../app/state.js";
import type { Store } from "../app/store.js";
import { failureToast } from "../app/story-mutation.js";
import { errorMessage, pushToast } from "../app/toasts.js";
import { storyChangeRefusal, SWITCHING_TOAST } from "../story/story-policy.js";
import type { FactEditorActionDependencies } from "./actions.js";
import { runFactSave } from "./save.js";
import { STATES_UNAVAILABLE_TOAST, type FactsState } from "./state.js";

export interface ProposedChange extends FactStateProposal, FactStateProposalRequest {
  readonly name: string;
  readonly source: string;
}

export interface ProposalActions {
  suggest(payload: StoryPayload, genId: string): Promise<void>;
  accept(proposal: ProposedChange): Promise<void>;
  reject(proposal: ProposedChange): void;
}

/** Check the originating part, even after the writer moves on. An edit,
 * a different take or a new intervening Anchor can invalidate the review. */
export function proposalTarget(payload: StoryPayload, proposal: ProposedChange) {
  if (payload.id !== proposal.storyId) return null;
  const index = payload.path.findIndex((part) => part.id === proposal.partId);
  const take = payload.path[index];
  if (!take || take.genId !== proposal.genId || take.text !== proposal.source) return null;
  const fact = payload.facts.find((entry) => entry.id === proposal.factId);
  if (!fact) return null;
  const current = resolveFactState(fact, payload.path.slice(0, index + 1));
  if (current.kind !== "active" || current.state.id !== proposal.stateId
    || current.state.text !== proposal.currentText || current.state.anchorPartId === take.id) return null;
  return { fact, partNumber: index + 1 };
}

export function createProposalActions(store: Store<AppState>, deps: FactEditorActionDependencies): ProposalActions {
  const update = (change: (facts: FactsState) => FactsState) =>
    store.set((state) => ({ ...state, facts: change(state.facts) }));

  const reject = (proposal: ProposedChange) => update((facts) => ({
    ...facts, proposals: facts.proposals.filter((item) => item !== proposal)
  }));

  async function suggest(payload: StoryPayload, genId: string): Promise<void> {
    const { connection } = store.get();
    const take = payload.path.find((part) => part.genId === genId);
    if (!take || take.role === "summary" || !payload.facts.length || connection.kind !== "connected"
      || !connection.factProposalPreference || !connection.api.suggestFactStates) return;
    const storyId = payload.id;
    const request = { storyId, genId, partId: take.id };
    try {
      if (!await connection.factProposalPreference(storyId) || store.get().connection !== connection) return;
      update((facts) => ({ ...facts, checking: [...facts.checking, request] }));
      const proposals = await connection.api.suggestFactStates(request);
      if (store.get().connection !== connection) return;
      const pathIds = payload.path.map((part) => part.id);
      const changes = proposals.flatMap((proposal) => {
        const fact = payload.facts.find((entry) => entry.id === proposal.factId);
        if (!fact || !take.text.includes(proposal.quote)) return [];
        const change = { ...proposal, ...request, name: factName(fact, pathIds), source: take.text };
        return proposalTarget(payload, change) === null ? [] : [change];
      });
      if (!changes.length) return;
      update((facts) => ({ ...facts, proposals: [...changes, ...facts.proposals] }));
      const { route } = store.get();
      const where = isStoryPage(route) && route.id === storyId ? "Facts (f)" : `Facts for ${payload.title}`;
      pushToast(store, `Review ${changes.length} Fact State ${changes.length === 1 ? "change" : "changes"} in ${where}.`);
    } catch (error) {
      pushToast(store, `Could not suggest Fact State changes for ${payload.title}. ${errorMessage(error)}`);
    } finally {
      if (store.get().facts.checking.includes(request)) {
        update((facts) => ({ ...facts, checking: facts.checking.filter((item) => item !== request) }));
      }
    }
  }

  async function accept(proposal: ProposedChange): Promise<void> {
    const state = store.get();
    const { storyId, partId, factId, text } = proposal;
    if (state.facts.busy || !state.facts.proposals.includes(proposal) || !isStoryPage(state.route)
      || state.route.id !== storyId || state.story.kind !== "loaded") return;
    const refusal = state.story.switching !== null ? SWITCHING_TOAST : storyChangeRefusal(state, storyId);
    if (refusal !== null) return pushToast(store, refusal);
    if (state.connection.kind !== "connected" || !state.connection.api.createFactState) {
      return pushToast(store, STATES_UNAVAILABLE_TOAST);
    }
    const target = proposalTarget(state.story.payload, proposal);
    if (target === null) return pushToast(store, "This Fact State change is out of date.");
    update((facts) => ({ ...facts, busy: true }));
    const result = await runFactSave(state.connection.api, {
      kind: "state-create", storyId, factId, body: { text, anchorPartId: partId },
      knownStateIds: new Set(target.fact.states.map((item) => item.id))
    });
    update((facts) => ({ ...facts, busy: false }));
    if (result.kind !== "unresolved" && result.payload !== null) deps.story.adoptPayload(storyId, result.payload);
    if (result.kind !== "saved") return pushToast(store, failureToast(result, "Saving the Fact State"));
    reject(proposal);
    pushToast(store, `Fact State saved at part ${target.partNumber}.`);
  }

  return { suggest, accept, reject };
}
