import type { ContinuationPromptEntry } from "../shared/continuation-plan.js";
import { attributionAfterReplacement } from "../shared/human-edit.js";
import { activePath } from "../shared/story-tree.js";
import { MERGE_TOKEN_NOTICE } from "../shared/take-merge.js";
import { alternativePrefix } from "../shared/token-continuation.js";
import type { Story, StoryNode } from "../shared/types.js";
import { ServiceError } from "./errors.js";
import type { StoryStore } from "./stories.js";
import { sha256 } from "./story-format.js";
import { clipRanges } from "./story-nodes.js";
import { parseTokenAlternative } from "./worker-continue-target.js";

export type TokenRecordReader = Pick<StoryStore, "loadTokenProbabilities">;

/** A temporary sibling supplies the last assistant turn. Its own identity
 * keeps Facts and chapter breaks anchored to the old take off this line. */
export async function prepareTokenContinuation(
  story: Story, body: Record<string, unknown>, reader: TokenRecordReader | undefined
) {
  const choice = parseTokenAlternative(body.alternative);
  const path = activePath(story);
  const position = path.findIndex((node) => node.id === choice.sourceId);
  const source = path[position];
  if (!source || source.role === "summary" || source.parentId !== body.parentId
    || sha256(source.text) !== body.expectedTextHash) {
    throw new ServiceError(409, "The selected take has changed. Open token probabilities again.");
  }
  if (source.mergeInstruction) throw new ServiceError(400, MERGE_TOKEN_NOTICE);
  if (!reader) throw new ServiceError(400, "Token probabilities are unavailable.");
  const record = await reader.loadTokenProbabilities(story.id, source.id);
  const prefix = alternativePrefix(source.text, record, choice);
  if (!prefix) {
    throw new ServiceError(409, "Select a complete alternative from the current take.");
  }
  const retainedLength = prefix.length - choice.token.length;
  const attribution = attributionAfterReplacement(
    source.attribution ?? null, retainedLength, source.text.length, choice.token.length, source.text.length
  );
  const rewrittenSpans = clipRanges(source.rewrittenSpans ?? [], retainedLength);
  const edits = {
    ...(attribution ? { attribution } : {}),
    ...(rewrittenSpans.length ? { rewrittenSpans } : {})
  };
  const part: StoryNode = {
    id: `prefill:${source.id}`, parentId: source.parentId, activeChildId: null,
    text: prefix, instruction: source.instruction, createdAt: source.createdAt, model: source.model,
    imageAttachments: source.imageAttachments
  };
  return { part, edits, contextParts: [...path.slice(0, position), part] };
}

/** The prefix has no stored revision. Cite its exact prompt text in the
 * Generation Record, leaving earlier parts as revision references. */
export function inlinePrefill(
  entries: readonly ContinuationPromptEntry[], partId: string
): readonly ContinuationPromptEntry[] {
  return entries.map((entry) => entry.partId === partId ? { category: "voice", turn: entry.turn } : entry);
}
