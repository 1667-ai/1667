import { factName } from "../../../../shared/fact-view.js";
import type { SemanticGridFact, SemanticGridPart } from "../../../../shared/semantic-grid.js";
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

/** Two 32-bit FNV-1a lanes over every string, so the signature stays short
 * however many parts there are. */
function hashStrings(strings: Iterable<string>): string {
  let low = 0x811c9dc5;
  let high = 0x01000193;
  for (const text of strings) {
    for (let index = 0; index < text.length; index += 1) {
      const unit = text.charCodeAt(index);
      low = Math.imul(low ^ unit, 0x01000193);
      high = Math.imul(high + unit, 0x85ebca6b) ^ (high >>> 13);
    }
    low = Math.imul(low ^ 0xff, 0x01000193);
    high = Math.imul(high + 0xff, 0x85ebca6b);
  }
  return `${(low >>> 0).toString(36)}${(high >>> 0).toString(36)}`;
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
  const strings = function* (): Generator<string> {
    for (const part of parts) {
      yield part.id;
      yield part.text;
    }
    for (const fact of facts) {
      yield fact.name;
      yield* fact.keys;
    }
  };
  return { parts, facts, signature: `${parts.length}:${facts.length}:${hashStrings(strings())}` };
}
