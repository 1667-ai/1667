import { factStateProposalCapacity, resolveFactState } from "../shared/fact-state.js";
import type { FactStateProposal, FactStateProposalTarget } from "../shared/fact-state-proposals.js";
import { factName } from "../shared/fact-view.js";
import { sameAdvisorLine } from "../shared/story-advisors.js";
import type { StoryPayload } from "../shared/types.js";
import { unicodeScalarLength } from "../shared/unicode.js";

export interface ProposedChange extends FactStateProposal, FactStateProposalTarget {
  readonly name: string;
  readonly sourceName?: string;
  readonly sourceTag: string | null;
  readonly source: string;
}

/** A replay can omit the version. A later Library refresh cannot supply
 * the version of the prose the writer actually reviewed. */
export function proposalVersion(payload: StoryPayload) {
  const version = payload.aggregateVersion;
  return version && version.kind !== "absent" ? version : null;
}

/** A refused direction may advance the revision without replacing the
 * selected take. Only review the last completed sibling and its own Facts. */
export function selectedAdvisorTake(completed: StoryPayload | undefined, current: StoryPayload) {
  if (!completed || !proposalVersion(completed) || !proposalVersion(current)) return null;
  const saved = completed.path.at(-1);
  const selected = current.path.at(-1);
  if (!saved?.genId || !selected || saved.genId !== selected.genId || saved.updatedAt !== selected.updatedAt) return null;
  if (completed !== current && !sameAdvisorLine(completed, current)) return null;
  return selected;
}

/** Check the originating part, even after the writer moves on. An edit,
 * a different take or a new intervening Anchor can invalidate the review. */
export function proposalTarget(payload: StoryPayload, proposal: ProposedChange) {
  const reviewedVersion = proposalVersion(payload);
  if (payload.id !== proposal.storyId || !reviewedVersion) return null;
  const index = payload.path.findIndex((part) => part.id === proposal.partId);
  const take = payload.path[index];
  if (!take || (take.genId ?? null) !== proposal.genId || take.text !== proposal.source) return null;
  if (proposal.genId === null && take.updatedAt !== undefined) return null;
  const fact = payload.facts.find((entry) => entry.id === proposal.factId);
  if (!fact || fact.name !== proposal.sourceName || fact.tag !== proposal.sourceTag) return null;
  const current = resolveFactState(fact, payload.path.slice(0, index + 1));
  if (current.kind !== "active" || current.state.id !== proposal.stateId
    || current.state.text !== proposal.currentText
    || unicodeScalarLength(proposal.text) > factStateProposalCapacity(fact.states, take.id)) return null;
  return { fact, partNumber: index + 1, reviewedVersion };
}

export function reviewFactStateProposals(
  payload: StoryPayload,
  request: FactStateProposalTarget,
  proposals: readonly FactStateProposal[]
): ProposedChange[] {
  const index = payload.path.findIndex((part) => part.id === request.partId);
  const take = payload.path[index];
  if (!take) return [];
  const pathIds = payload.path.slice(0, index + 1).map((part) => part.id);
  return proposals.flatMap((proposal) => {
    const fact = payload.facts.find((entry) => entry.id === proposal.factId);
    if (!fact || !proposal.quote.trim() || !take.text.includes(proposal.quote)) return [];
    const change = {
      ...proposal, ...request, name: factName(fact, pathIds),
      sourceName: fact.name, sourceTag: fact.tag, source: take.text
    };
    return proposalTarget(payload, change) === null ? [] : [change];
  });
}
