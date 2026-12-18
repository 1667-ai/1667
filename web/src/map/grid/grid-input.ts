import { factName } from "../../../../shared/fact-view.js";
import type { SemanticGridFact, SemanticGridPart } from "../../../../shared/semantic-grid.js";
import { hashGridText } from "../../../../shared/semantic-grid-random.js";
import { isChapterSummary } from "../../../../shared/story-tree.js";
import type { NodeStub, StoryPayload } from "../../../../shared/types.js";
import { isPendingTake } from "../pending-take.js";

/** A part is a tile unless it is a chapter summary or the take being written. */
export function isGridPart(node: NodeStub): boolean {
  return !isChapterSummary(node) && !isPendingTake(node.id);
}

export interface GridInput {
  readonly parts: readonly SemanticGridPart[];
  readonly facts: readonly SemanticGridFact[];
  /** Changes only when a part's id or text, or a Fact's name or keys, changes. */
  readonly signature: string;
}

export function buildGridInput(payload: StoryPayload): GridInput {
  const parts: SemanticGridPart[] = [];
  for (const node of payload.nodes) {
    if (isGridPart(node)) parts.push({ id: node.id, text: node.preview });
  }
  const facts: SemanticGridFact[] = payload.facts.map((fact) => ({
    name: factName(fact),
    keys: [...fact.keys]
  }));
  return { parts, facts, signature: `${parts.length}:${facts.length}:${hashGridText(JSON.stringify([parts, facts]))}` };
}
