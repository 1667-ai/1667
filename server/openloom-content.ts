import { isTextBlock, type LoomNode, type TokenRecord } from "@1667-ai/openloom";
import { MAX_ALTERNATIVE_TOKENS } from "../shared/token-probability-policy.js";
import type { TokenProbabilityRecord, TokenProbabilityStep } from "../shared/token-probabilities.js";
import { createTokenProbabilities, parseTokenProbabilitiesWire } from "../shared/token-probability-wire.js";
import {
  isSourceImageMediaType, MAX_ACTIVE_PROMPT_IMAGES, MAX_PROJECT_DRAFT_IMAGE_LEASES, type StoryImageAttachment
} from "../shared/image-attachment.js";
import type { StoryNode } from "../shared/types.js";
import { ServiceError } from "./errors.js";
import { launchImageNormalizeChild } from "./image-normalize-launcher.js";
import { attachPendingTokenProbabilities } from "./story-node-token-probabilities.js";
import type { StoryObjectStore } from "./story-objects.js";
import { namespace, paragraphPrefix } from "./openloom-tree.js";

function convertTokens(source: LoomNode, tokens: TokenRecord): TokenProbabilityRecord | undefined {
  const index = tokens.block ?? 0;
  const block = source.content[index]!;
  if (!isTextBlock(block)) return;
  let offset = source.content.slice(0, index).filter(isTextBlock).reduce((n, item) => n + item.text.length, 0)
    + Buffer.from(block.text).subarray(0, tokens.startByte ?? 0).toString().length - paragraphPrefix(source).length;
  const steps: TokenProbabilityStep[] = [];
  let requested = 1;
  for (const { text, logprob, alternatives = [] } of tokens.items) {
    if (logprob === undefined) {
      if (steps.length) break;
      offset += text.length;
      continue;
    }
    const choices = alternatives.flatMap(item => item.logprob === undefined ? [] :
      [{ token: item.text, logprob: item.logprob }]).slice(0, MAX_ALTERNATIVE_TOKENS);
    requested = Math.max(requested, choices.length);
    steps.push({ token: text, logprob, alternatives: choices });
  }
  if (!steps.length) return;
  return createTokenProbabilities({ requested, steps, truncated: steps.length < tokens.items.length }, offset);
}

export function importTokens(node: StoryNode, source: LoomNode, notices: Set<string>) {
  const record = namespace(source).probabilities;
  const tokens = source.generation?.tokens;
  if (record === undefined && tokens === undefined) return;
  try {
    const value = record === undefined ? convertTokens(source, tokens!) :
      parseTokenProbabilitiesWire(JSON.stringify(record));
    if (!value || !node.text.startsWith(value.steps.map(step => step.token).join(""), value.textOffset)) {
      throw new Error("Unaligned tokens.");
    }
    node.tokenProbabilities = true;
    attachPendingTokenProbabilities(node, value);
  } catch {
    notices.add("Some token data is available only in the Open Loom source.");
  }
}

export function portableTokens(text: string, value: TokenProbabilityRecord): TokenRecord | undefined {
  // A trim can shorten the first or last sampled token. Publish only verified
  // boundaries in the standard block. The extension keeps the complete record.
  const verified = (step: TokenProbabilityStep) =>
    step.alternatives.some(item => item.token === step.token && item.logprob === step.logprob);
  const first = value.steps[0];
  const last = value.steps.at(-1);
  if (!first || !last) return;
  const start = verified(first) ? 0 : 1;
  const end = value.steps.length - (verified(last) ? 0 : 1);
  if (start >= end) return;
  const offset = value.textOffset + (start ? first.token.length : 0);
  const items = value.steps.slice(start, end).map(step => ({
    text: step.token, logprob: step.logprob,
    alternatives: step.alternatives.filter(item => item.token.length > 0).map(item => ({ text: item.token, logprob: item.logprob }))
  }));
  if (items.some(item => !item.text) || !text.startsWith(items.map(item => item.text).join(""), offset)) return;
  return { startByte: Buffer.byteLength(text.slice(0, offset)), items };
}

export async function importImages(
  source: LoomNode, node: StoryNode, objects: StoryObjectStore, notices: Set<string>,
  cache: Map<string, StoryImageAttachment | null>
) {
  const attachments: StoryImageAttachment[] = [];
  for (const block of source.content) {
    if (isTextBlock(block)) continue;
    if (block.type !== "image" || typeof block.ref !== "string" ||
      !isSourceImageMediaType(block.mimeType) || !block.ref.startsWith("data:" + block.mimeType + ";base64,")) {
      notices.add("1667 keeps external media and unknown blocks in the source. It does not fetch links.");
      continue;
    }
    // Bound the number of child processes, including failed decodes.
    if (attachments.length >= MAX_ACTIVE_PROMPT_IMAGES ||
        (!cache.has(block.ref) && cache.size >= MAX_PROJECT_DRAFT_IMAGE_LEASES)) {
      notices.add("Additional images remain in the Open Loom source.");
      continue;
    }
    const cached = cache.get(block.ref);
    if (cached !== undefined) {
      if (cached && !attachments.some(image => image.objectId === cached.objectId)) attachments.push(cached);
      continue;
    }
    cache.set(block.ref, null);
    const bytes = Buffer.from(block.ref.slice(block.ref.indexOf(",") + 1), "base64");
    try {
      const normalized = await launchImageNormalizeChild(bytes, block.mimeType);
      const objectId = await objects.storeImage(Buffer.from(normalized.bytes));
      const image = {
        objectId, mediaType: normalized.mediaType, width: normalized.width, height: normalized.height,
        byteLength: normalized.bytes.byteLength
      };
      cache.set(block.ref, image);
      if (!attachments.some(entry => entry.objectId === objectId)) attachments.push(image);
    } catch (error) {
      if (!(error instanceof ServiceError) || error.status >= 500) throw error;
      notices.add("1667 kept an unsupported image in the Open Loom source.");
    }
  }
  if (attachments.length) node.imageAttachments = attachments;
}
