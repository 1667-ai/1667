import { hasUnpairedSurrogate } from "./unicode.js";
import { childrenOf } from "./story-tree.js";
import type { NodeStub, StoryNode, StoryPayload } from "./types.js";

export interface TakePair {
  readonly takeA: string;
  readonly takeB: string;
}

export interface TakeMerge extends TakePair {
  readonly mode: "merge" | "synthesize";
}

export interface TakeComparison {
  readonly events: string;
  readonly tone: string;
  readonly facts: string;
}

export const SYNTHESIS_DIRECTION = "Synthesize a new take from A and B.";
export const MERGE_RETAKE_NOTICE = "Choose Merge takes to select the sources again. Use Shift+R for a new instruction.";
export const MERGE_TOKEN_NOTICE = "Token alternatives cannot include both sources. Choose Merge takes to use them again.";
export const MERGE_UNCONFIRMED = "Save not confirmed. Check the map before starting another merge.";

export function needsMergeSources(take: StoryNode): boolean {
  return take.mergeInstruction === true;
}

export const MERGE_DESCRIPTION = "You tell the model what to keep from each take.";
export const SYNTHESIS_DESCRIPTION = "The model chooses ideas from both takes and writes a new version.";
export const SYNTHESIS_HINT = "Synthesis works best with a strong model.";
export const NEED_SIBLINGS = "Select a part with at least two prose takes.";

export type TakeChoice = Pick<NodeStub, "id" | "parentId" | "preview"> & { number: number };

export function siblingTakes(story: StoryPayload, focusedId: string | null): TakeChoice[] {
  const part = story.nodes.find((node) => node.id === focusedId);
  if (!part) return [];
  // Use the manuscript's sibling positions before filtering ineligible takes.
  return childrenOf(story, part.parentId).flatMap(({ id, parentId, role, preview }, index) =>
    role || !preview.trim() ? [] : [{ id, parentId, preview, number: index + 1 }]);
}

// A failed provider attempt can advance the aggregate revision without
// touching the manuscript. A real story edit invalidates the comparison.
export function sameTakeReview(before: StoryPayload, after: StoryPayload): boolean {
  return before === after || (before.id === after.id && before.updatedAt === after.updatedAt
    && before.nodes.length === after.nodes.length
    && before.nodes.every((node, index) => node.id === after.nodes[index]?.id
      && node.preview === after.nodes[index]?.preview && node.lastTouched === after.nodes[index]?.lastTouched)
    && before.path.length === after.path.length
    && before.path.every((part, index) => part.id === after.path[index]?.id && part.text === after.path[index]?.text));
}

export function takeLabel(take: TakeChoice): string {
  return take.number + " · " + take.preview.replace(/\s+/gu, " ").trim();
}

export function decodeTakeComparison(value: unknown): TakeComparison {
  const section = (key: keyof TakeComparison): string => {
    const text = value && typeof value === "object" ? (value as Record<string, unknown>)[key] : null;
    if (typeof text !== "string" || !text.trim() || text.length > 4096
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text) || hasUnpairedSurrogate(text)) {
      throw new Error("Missing or invalid " + key);
    }
    return text.trim();
  };
  return { events: section("events"), tone: section("tone"), facts: section("facts") };
}

export const SAMPLE_COMPARISON: TakeComparison = {
  events: "Sample comparison. A delays the discovery. B reveals it immediately.",
  tone: "A builds tension. B opens with surprise.",
  facts: "Only B identifies the witness."
};
