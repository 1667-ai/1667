import { canonicalJson } from "./canonical-json-core.js";
import { assembleChapterContext } from "./chapters.js";
import type { ContinueResult } from "./continuation-intent.js";
import type { StoryNode, StoryPayload } from "./types.js";
import { hasUnpairedSurrogate, unicodeScalarLength } from "./unicode.js";

export const DEFAULT_ADVISORS = [
  "Plot editor — make a choice carry an immediate consequence.",
  "Genre reader — fulfill a promise of the genre in an unexpected way.",
  "Contrarian — overturn an assumption without breaking character."
].join("\n");

export const MAX_ADVISOR_DESCRIPTION_CHARS = 1_536;

export function advisorDescriptionError(text: string): string | null {
  if (hasUnpairedSurrogate(text) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) {
    return "Advisor descriptions contain invalid characters.";
  }
  if (unicodeScalarLength(text, MAX_ADVISOR_DESCRIPTION_CHARS) > MAX_ADVISOR_DESCRIPTION_CHARS) {
    return "Use at most 1,536 characters for all three advisors.";
  }
  if (text.trim() === "") return null;
  const lines = text.trim().split(/\r?\n/);
  return lines.length === 3 && lines.every((line) => line.trim() !== "" && !line.includes("\r"))
    ? null
    : "Enter three advisor descriptions, one per line.";
}

export function resolveAdvisors(story?: string, settings?: string): string[] {
  return (story?.trim() || settings?.trim() || DEFAULT_ADVISORS).split("\n").map((line) => line.trim());
}

export interface StoryDirection {
  readonly advisor: string;
  readonly direction: string;
}

export interface DirectionChoice extends StoryDirection {
  readonly selected: boolean;
}

function reviewedSummaries(story: StoryPayload, end: number): string {
  const context = assembleChapterContext(story.path.slice(0, end), story.chapterBreaks, story.nodes);
  return JSON.stringify(context.filter((part) => part.chapterBreakId !== undefined)
    .map(({ id, text, instruction }) => [id, text, instruction]));
}

/** A provider receipt may change the revision without changing what the
 * writer reviewed. A different line or changed prose requires a new review. */
export function sameAdvisorLine(before: StoryPayload, after: StoryPayload, through?: string | null): boolean {
  const end = through === undefined ? before.path.length : through === null
    ? 0 : before.path.findIndex((part) => part.id === through) + 1;
  if (through && end === 0) return false;
  if (through === undefined && before.path.length !== after.path.length) return false;
  if (before.title !== after.title && !(through === null && before.title === "Untitled")) return false;
  if (before.id !== after.id || before.authorBrief !== after.authorBrief || before.authorsNote !== after.authorsNote
    || before.advisorDescriptions !== after.advisorDescriptions || before.factsBudgetTokens !== after.factsBudgetTokens
    || canonicalJson(before.facts) !== canonicalJson(after.facts)
    || canonicalJson(before.chapterBreaks) !== canonicalJson(after.chapterBreaks)) return false;
  for (let index = 0; index < end; index++) {
    const part = before.path[index]!;
    const current = after.path[index];
    if (current?.id !== part.id || current.text !== part.text || current.instruction !== part.instruction) return false;
  }
  return !before.chapterBreaks.length || reviewedSummaries(before, end) === reviewedSummaries(after, end);
}

/** Return the editable choices only when unfinished work can be retried.
 * A saved partial counts as a take but interrupts the batch. */
export async function writeDirections(
  choices: readonly DirectionChoice[],
  parentId: string | null,
  sibling: StoryNode | null,
  write: (instruction: string, sibling: StoryNode | null, index: number, preceding?: readonly string[]) => Promise<ContinueResult>,
  slots = 1
) {
  const remaining = [...choices];
  const selected = choices.flatMap((choice, index) => choice.selected ? [index] : []);
  const width = Math.max(1, Math.min(3, slots));
  for (let start = 0; start < selected.length; start += width) {
    const group = selected.slice(start, start + width);
    // The last choice owns the visible stream and any partial save.
    const index = group.at(-1)!;
    const preceding = group.slice(0, -1).map((i) => choices[i]!.direction.trim());
    const result = await write(choices[index]!.direction.trim(), sibling, index, preceding.length ? preceding : undefined);
    if (result.kind === "stopped") return null;
    if (result.kind === "failed") break;
    // A lost response can hide a completed group. Only a confirmed partial
    // save path proves the other requests were discarded.
    const partial = result.kind === "partial" || ("partial" in result && result.partial);
    for (const i of partial ? [index] : group) {
      remaining[i] = { ...choices[i]!, selected: false };
    }
    if (result.kind === "uncertain") {
      return { choices: remaining, sibling, pendingGenId: result.genId, pendingIndex: index };
    }
    if (result.kind === "inactive" || result.part.parentId !== parentId) {
      return remaining.some((item) => item.selected) ? { choices: remaining, sibling, inactive: true } : null;
    }
    sibling = result.part;
    if (result.kind === "partial") break;
  }
  return remaining.some((item) => item.selected) ? { choices: remaining, sibling } : null;
}

export const SAMPLE_DIRECTIONS = [
  "Let the next choice cost the protagonist a trusted ally.",
  "Bring back an earlier clue as a warning.",
  "Have the apparent enemy offer exactly the help the protagonist needs."
];

export function decodeStoryDirections(value: unknown): readonly StoryDirection[] {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((item) =>
    typeof item?.advisor === "string" && item.advisor.trim() && !/[\r\n]/.test(item.advisor)
    && item.advisor.length <= MAX_ADVISOR_DESCRIPTION_CHARS * 2
    && typeof item.direction === "string" && item.direction.trim() && item.direction.length <= 512
    && !/[\u0000-\u001f\u007f]/.test(item.direction) && !hasUnpairedSurrogate(item.direction)
  ) || advisorDescriptionError(value.map((item) => item.advisor).join("\n")) !== null
    || new Set(value.map((item) => item.direction.trim())).size !== 3) {
    throw new Error("Expected three different directions. Try again.");
  }
  return value;
}
