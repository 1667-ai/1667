import { DEFAULT_INSTRUCTION, type ContinuationPlan, type ContinuationPromptEntry } from "./continuation-plan.js";
import type { ContinuationReservation, FixedContextAdmission, FixedContextSettings } from "./fact-admission.js";
import { estimateImageTokens, type ImageTokenStrategy } from "./image-input-capabilities.js";
import { recallStoryPassages } from "./story-memory.js";
import { estimateTokens } from "./tokens.js";
import type { Story, StoryNode } from "./types.js";

const MAX_MEMORY_TOKENS = 1_500;

function entryTextTokens(entry: ContinuationPromptEntry): number {
  const size = entry.turn.blocks.reduce((sum, block) => sum + (block.kind === "image" ? 0 : block.text.length), 0);
  return Math.ceil(size / 4) + 4;
}

function entryImageTokens(entry: ContinuationPromptEntry, strategy: ImageTokenStrategy | null): number {
  if (strategy === null) return 0;
  return entry.turn.blocks.reduce((sum, block) => block.kind === "image"
    ? sum + estimateImageTokens(strategy, block.image.width, block.image.height)
    : sum, 0);
}

/** Fact admission reserves only the new request and the mandatory last pair.
 * The plan already excludes attachments replaced by summaries. */
export function continuationReservation(
  plan: ContinuationPlan, strategy: ImageTokenStrategy | null, includeSources = false
): ContinuationReservation {
  // A merge admits all source text as fixed input, including both drafts.
  if (includeSources) {
    const imageTokens = plan.entries.reduce((sum, entry) => sum + entryImageTokens(entry, strategy), 0);
    return { imageTokens, lastPartTokens: 0 };
  }
  const last = plan.entries.findLast((entry) => entry.partId !== undefined)?.partId;
  let imageTokens = 0;
  let lastPartTokens = 0;
  for (const entry of plan.entries) {
    if (entry.partId !== undefined && entry.partId !== last) continue;
    imageTokens += entryImageTokens(entry, strategy);
    // Admission already covers any operation contract on this turn.
    if (entry.partId !== undefined) {
      for (const block of entry.turn.blocks) {
        if (block.kind === "source") lastPartTokens += 4 + estimateTokens(block.text);
      }
    }
  }
  return { imageTokens, lastPartTokens };
}

function currentChapter(story: Pick<Story, "firstChapterTitle" | "chapterBreaks">, parts: readonly StoryNode[]): string {
  const titles = new Map(story.chapterBreaks.map((item) => [item.parentPartId, item.title]));
  for (let index = parts.length - 1; index >= 0; index--) {
    const title = titles.get(parts[index]!.id);
    if (title !== undefined) return title;
  }
  return story.firstChapterTitle ?? "";
}

/** Apply the window once, after Fact admission. Both the request preview
 * and generation use the exact same history, including summary substitution
 * and the final prefill or boundary. Only complete history pairs can leave.
 * Null marks an image request whose last pair cannot fit. */
export function fitContinuationHistory(
  plan: ContinuationPlan,
  story: Pick<Story, "id" | "firstChapterTitle" | "chapterBreaks">,
  parts: readonly StoryNode[],
  instruction: string,
  admission: FixedContextAdmission,
  settings: FixedContextSettings,
  imageStrategy: ImageTokenStrategy | null
): ContinuationPlan | null {
  if (settings.contextWindow === null || parts.length === 0) return plan;
  const usable = settings.contextWindow - settings.maxTokens;
  // Fixed admission rejects these settings before generation. Keep the
  // full chapter diagnostics available to the preview.
  if (usable <= 0) return plan;
  let available = usable;
  let visual = 0;
  const costs = new Map<string, number>();
  const images = new Map<string, number>();
  for (const entry of plan.entries) {
    const imageTokens = entryImageTokens(entry, imageStrategy);
    const tokens = entryTextTokens(entry) + imageTokens;
    if (entry.partId === undefined) {
      available -= tokens;
      visual += imageTokens;
    } else {
      costs.set(entry.partId, (costs.get(entry.partId) ?? 0) + tokens);
      if (imageTokens > 0) images.set(entry.partId, imageTokens);
    }
  }
  const history = [...costs.keys()];
  if (history.length === 0) return plan;
  // Always preserve the final pair: an append depends on its exact ending.
  let start = history.length - 1;
  let remaining = available - costs.get(history[start]!)!;
  if (remaining < 0 && plan.entries.some((entry) => entry.turn.blocks.some((block) => block.kind === "image"))) {
    return null;
  }
  while (start > 0 && costs.get(history[start - 1]!)! <= remaining) {
    remaining -= costs.get(history[--start]!)!;
  }
  // Summaries can already have made enough room. Leave short stories
  // unchanged and never displace fitting history to recall a summary source.
  if (start === 0) {
    if (parts.every((part) => costs.has(part.id))) return plan;
    const raw = parts.reduce((sum, part) => sum + estimateTokens(part.text)
      + estimateTokens(part.instruction.trim() || DEFAULT_INSTRUCTION) + 8
      + (imageStrategy === null ? 0 : (part.imageAttachments ?? []).reduce((total, image) =>
        total + estimateImageTokens(imageStrategy, image.width, image.height), 0)), 0);
    if (raw <= available) return plan;
  }

  const retained = new Set(history.slice(start));
  for (const [id, tokens] of images) if (retained.has(id)) visual += tokens;
  const recall = (space: number) => recallStoryPassages({
    storyId: story.id,
    parts,
    retained,
    direction: instruction === DEFAULT_INSTRUCTION ? parts.at(-1)!.instruction : instruction,
    keys: admission.facts.flatMap((fact) => fact.keys),
    chapter: currentChapter(story, parts),
    budget: Math.min(MAX_MEMORY_TOKENS, Math.floor((usable - visual) / 5), space)
  });
  let memory = recall(start === 0 ? remaining : available - costs.get(history.at(-1)!)!);
  if (memory === null && start === 0) return plan;
  if (memory !== null) {
    const initialStart = start;
    const cost = estimateTokens(memory.text) + 4;
    while (remaining < cost && start < history.length - 1) {
      const id = history[start++]!;
      remaining += costs.get(id)!;
      visual -= images.get(id) ?? 0;
      retained.delete(id);
    }
    // A displaced pair can contain the best match. Rank the final candidate
    // set once more, bounded by the space we already freed.
    if (start !== initialStart) {
      memory = recall(remaining);
      // An excerpt of only the history we just removed adds no information.
      // Keep that history intact and use only its spare space for recall.
      const displaced = new Set(history.slice(initialStart, start));
      if (memory?.sources.every((source) => displaced.has(source.partId))) memory = null;
      // Losing a scene name can shrink the result. Bring back as much
      // contiguous history as fits without repeating a recalled source.
      const finalCost = memory === null ? 0 : estimateTokens(memory.text) + 4;
      while (start > initialStart) {
        const id = history[start - 1]!;
        const nextVisual = visual + (images.get(id) ?? 0);
        if (memory?.sources.some((source) => source.partId === id)
          || costs.get(id)! + finalCost > remaining
          || finalCost > Math.floor((usable - nextVisual) / 5)) break;
        visual = nextVisual;
        remaining -= costs.get(id)!;
        retained.add(id);
        start--;
      }
      if (memory === null) memory = recall(remaining);
    }
  }

  const entries = plan.entries.filter((entry) => entry.partId === undefined || retained.has(entry.partId))
    .map((entry) => entry.category === "note"
      ? { ...entry, partsAfterNote: Math.min(entry.partsAfterNote, retained.size) }
      : entry);
  if (memory !== null) {
    // A bounded source excerpt stays inline in Generation Records, exactly
    // like a rewrite excerpt. The links belong only to the live projection.
    const beforeHistory = entries.findIndex((entry) => entry.category === "note" || entry.partId !== undefined);
    entries.splice(beforeHistory, 0, {
      category: "memory",
      sources: memory.sources,
      turn: {
        role: "system",
        blocks: [{ kind: "source", stability: "stable", boundaryAfter: "none", text: memory.text }]
      }
    });
  }
  return {
    ...plan,
    entries,
    prompt: { ...plan.prompt, turns: entries.map((entry) => entry.turn) },
    contextPartIds: plan.contextPartIds.filter((id) => !costs.has(id) || retained.has(id)),
    omittedParts: start
  };
}
