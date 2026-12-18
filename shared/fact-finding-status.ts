import type { FactConsistencyEvidence } from "./fact-consistency-contract.js";
import { resolveFactState } from "./fact-state.js";
import { isProseTake, pathTo } from "./story-tree.js";
import type { StoryPayload } from "./types.js";

export type FindingStatus = "current" | "off-line" | "stale";

export interface FindingReference {
  readonly takeId: string;
  readonly factId: string;
  readonly quote: string;
  readonly evidence?: FactConsistencyEvidence;
  readonly offLineAtRun?: boolean;
}

/** Resolve the state at the checked take, even if the writer now reads
 * another line. A later state farther along the line cannot supersede it. */
export function findingStatus(payload: StoryPayload, finding: FindingReference): FindingStatus {
  const { takeId, factId, evidence, quote } = finding;
  const take = payload.nodes.find(node => node.id === takeId);
  if (take === undefined || !isProseTake(take)) return "stale";
  const index = payload.path.findIndex(node => node.id === takeId);
  const text = payload.path[index]?.text ?? take.text;
  if (text !== undefined && !text.includes(quote)) return "stale";

  // Version 1 recorded only the quote and line selection.
  if (evidence !== undefined) {
    if (take.revisionId !== evidence.takeRevisionId) return "stale";
    const fact = payload.facts.find(item => item.id === factId);
    if (fact === undefined) return "stale";
    const path = index < 0 ? pathTo(payload, takeId) : payload.path.slice(0, index + 1);
    const resolved = resolveFactState(fact, path);
    if (resolved.kind !== "active" || resolved.state.id !== evidence.stateId
      || resolved.state.revisionId !== evidence.stateRevisionId) return "stale";
  }
  if (index >= 0) return "current";
  return finding.offLineAtRun ? "off-line" : "stale";
}
