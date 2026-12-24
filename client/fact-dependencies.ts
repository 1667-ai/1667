import { changeCurrent, type DependentPart, type FactChange, type FactDependencyReport } from "../shared/fact-dependencies.js";
import { resolveFactState } from "../shared/fact-state.js";
import type { StoryPayload } from "../shared/types.js";
import { textHash } from "./api.js";

export interface DependencyFindings {
  change: FactChange;
  report: FactDependencyReport;
}

export function dependencyRows({ change, report }: DependencyFindings, payload: StoryPayload) {
  const valid = changeCurrent(change, payload);
  const nodes = new Map(payload.nodes.map(node => [node.id, node]));
  const line = new Map(payload.path.map(node => [node.id, node]));
  return report.findings.map(part => {
    const node = nodes.get(part.partId);
    const active = line.get(part.partId);
    const stale = !valid || !node || node.role === "summary" || node.updatedAt !== part.updatedAt
      || (active && !active.text.includes(part.quote));
    return {
      part,
      status: stale ? "stale" as const : active ? "current" as const : "off-line" as const
    };
  });
}

/** Recheck the whole take after any line switch. The server checks the same
 * text again at commit. Use the effective replacement, even for keyed Facts
 * that would not be included automatically in the rewrite prompt. */
export async function dependencyRewrite(change: FactChange, part: DependentPart, payload: StoryPayload) {
  if (!changeCurrent(change, payload)) return null;
  const index = payload.path.findIndex(node => node.id === part.partId);
  const node = payload.path[index];
  if (!node || node.role === "summary" || await textHash(node.text) !== part.textHash) return null;
  const path = payload.path.slice(0, index + 1);
  const previous = resolveFactState({ states: change.previousStates }, path);
  const current = resolveFactState(change.fact, path);
  if (previous.kind !== "active" || (current.kind === "active" && previous.state.text === current.state.text)) return null;
  const instruction = [
    "Revise this part to reflect the changed Fact. Preserve the style and unrelated events.",
    "Passage to review: " + JSON.stringify(part.quote),
    ...(change.fact.name ? ["Fact name: " + JSON.stringify(change.fact.name)] : []),
    "Obsolete Fact (no longer true here): " + JSON.stringify(previous.state.text),
    current.kind === "active" ? "Current Fact: " + JSON.stringify(current.state.text)
      : "The Fact no longer applies. Remove the dependency without assuming the opposite."
  ].join("\n");
  return { node, start: 0, end: node.text.length, expected: node.text, instruction, destination: "take" as const };
}
