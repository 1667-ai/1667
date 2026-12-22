import type { StoryNode, StoryPayload } from "./types.js";
import { isProseTake } from "./story-tree.js";
import { DEFAULT_INSTRUCTION } from "./continuation-plan.js";
import { resolveDefaultContinueDirection } from "./writing-prompt-runtime.js";

export const INACTIVE_TAKE_NOTICE = "Text saved on another line. Open the map to find it.";

export type ContinueResult =
  | { readonly kind: "written" | "partial"; readonly part: StoryNode; readonly payload: StoryPayload }
  | { readonly kind: "inactive" }
  | { readonly kind: "uncertain"; readonly genId: string }
  | { readonly kind: "stopped"; readonly payload?: StoryPayload }
  | { readonly kind: "failed"; readonly message?: string };

/** Another window can switch lines while a take is written. Only our own
 * active take can anchor a follow-up request. */
export function savedContinuation(payload: StoryPayload, genId: string, partial = false): ContinueResult {
  const part = payload.path.at(-1);
  return part?.genId === genId
    ? { kind: partial ? "partial" : "written", part, payload }
    : { kind: "inactive" };
}

/** Continue without a parent uses the active leaf. A Retake always names
 * its parent (null at the root) and the take that supplies its images. */
export interface ContinueTarget {
  parentId?: string | null;
  retakeId?: string;
  alternative?: import("./token-continuation.js").TokenAlternative;
  merge?: import("./take-merge.js").TakeMerge;
  appendTo?: string;
  expectedTextHash?: string;
}

/** An advisor uses the previous answer to position the next sibling.
 * Only a Retake uses the selected take as an image source. */
export type TakePosition = Pick<StoryNode, "id" | "parentId"> & { readonly placementOnly?: true };

/** One canonical description of the continuation a writing surface is about
 * to ask for. Generation owns transport details; the meter consumes the same
 * context shape. Shared between the TUI (`tui/src/generation-action.ts`,
 * `tui/src/request-projection.ts`) and the web UI (`web/src/generation/`,
 * #409 step 5), so both compute the exact same append-vs-new-take decision
 * from the same story payload and focus. */
export interface ContinuationIntent {
  leaf: StoryNode | null;
  contextParts: StoryNode[];
  instruction: string;
  requestAppend: boolean;
  appendLast: boolean;
  fromSeam: boolean;
  focusPathIndex: number;
  parentId: string | null;
  retakeId?: string;
}

export function continuationIntent(
  payload: StoryPayload,
  focusedPathId: string | null,
  requestedInstruction: string,
  regenerateNode: TakePosition | null = null,
  defaultContinueDirection: string = DEFAULT_INSTRUCTION,
  forceTake = false
): ContinuationIntent {
  const path = payload.path;
  const leaf = path.at(-1) ?? null;
  const focusPathIndex = focusedPathId === null
    ? -1
    : path.findIndex((part) => part.id === focusedPathId);
  const focused = focusPathIndex < 0 ? null : path[focusPathIndex]!;
  const fromSeam = regenerateNode === null
    && leaf !== null
    && focused !== null
    && focused.id !== leaf.id;
  const requestAppend = regenerateNode === null
    && !forceTake
    && !fromSeam
    && requestedInstruction.trim().length === 0
    && leaf !== null
    && isProseTake(leaf);
  const crossesChapterBreak = requestAppend && payload.chapterBreaks.some(
    (chapterBreak) => chapterBreak.parentPartId === leaf?.id
  );
  const parentId = regenerateNode !== null ? regenerateNode.parentId
    : fromSeam ? focused!.id
    : requestAppend ? crossesChapterBreak ? leaf!.id : leaf!.parentId
    : leaf?.id ?? null;
  const contextEnd = regenerateNode !== null
    ? path.findIndex((part) => part.id === regenerateNode.parentId)
    : fromSeam ? focusPathIndex : path.length - 1;
  return {
    leaf,
    contextParts: contextEnd < 0 ? [] : path.slice(0, contextEnd + 1),
    instruction: requestedInstruction.trim()
      || (requestAppend && !crossesChapterBreak
        ? DEFAULT_INSTRUCTION
        : resolveDefaultContinueDirection(defaultContinueDirection)),
    requestAppend,
    appendLast: requestAppend && !crossesChapterBreak,
    fromSeam,
    focusPathIndex,
    parentId,
    ...(regenerateNode === null || regenerateNode.placementOnly ? {} : { retakeId: regenerateNode.id })
  };
}
