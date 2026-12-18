import {
  MERGE_DESCRIPTION, MERGE_UNCONFIRMED, NEED_SIBLINGS, sameTakeReview, siblingTakes, SYNTHESIS_DESCRIPTION, SYNTHESIS_DIRECTION,
  SYNTHESIS_HINT, takeLabel, type TakeChoice, type TakeComparison
} from "../../shared/take-merge.js";
import type { StoryPayload } from "../../shared/types.js";
import type { ActionContext } from "./action-context.js";
import { apiErrorCode } from "./api-error.js";
import { adoptSameStoryPayload } from "./story-adoption.js";
import type { AppSource } from "./app.js";
import { createComposer, moveComposerTo } from "./composer-model.js";
import { openInlineEditor } from "./editor-open.js";
import { generateTake } from "./generation-action.js";
import type { ResolvedKey } from "./keys.js";
import { resumeDirections } from "./story-directions.js";
import type { InlineEditorSession, RuntimeState } from "./state.js";

export interface TakeMergeTarget {
  kind: "take-merge";
  payload: StoryPayload;
  takes: TakeChoice[];
  a: number;
  b: number;
  step: "select" | "merge" | "synthesize";
  draft: string;
  comparison?: TakeComparison;
  comparing?: AbortController;
  pendingGenId?: string;
  unavailable?: boolean;
}

function display(state: RuntimeState, target: TakeMergeTarget) {
  const { takes, a, b, step, comparison } = target;
  const selection = [
    "Take A   " + takeLabel(takes[a]!),
    "Take B   " + takeLabel(takes[b]!)
  ];
  if (step === "synthesize") {
    selection.push(SYNTHESIS_DESCRIPTION, SYNTHESIS_HINT);
  } else {
    selection.push("Both originals stay. The new take will be their sibling.");
    selection.push("m  Merge        " + MERGE_DESCRIPTION + "\ns  Synthesize   " + SYNTHESIS_DESCRIPTION);
    if (comparison) {
      selection.push("Events\n" + comparison.events, "Tone\n" + comparison.tone, "Facts\n" + comparison.facts);
    } else {
      selection.push("Press c to compare events, tone and Facts with the utility model.");
    }
  }
  const editing = step === "merge";
  const initial = target.unavailable
    ? [NEED_SIBLINGS, target.draft].filter(Boolean).join("\n\n")
    : editing ? "" : selection.join("\n\n");
  const composer = createComposer(editing ? target.draft : initial);
  if (!editing) moveComposerTo(composer, 0);
  const heading = step === "select" ? "merge takes" : step === "merge" ? "merge instruction" : "synthesize";
  const title = target.unavailable ? "story changed" : heading + " · A " + takes[a]!.number + " · B " + takes[b]!.number;
  // A palette can suspend this editor while the comparison is running.
  // Refresh its document in place without taking focus from the palette.
  if (state.editor?.kind === "document" && state.editor.target === target && state.mode !== "EDITOR") {
    state.editor.composer = composer;
    state.editor.initial = initial;
    state.editor.title = title;
    return;
  }
  openInlineEditor(state, {
    target, composer, initial, title,
    placeholder: "Keep the dialogue from A and the ending from B.", returnMode: "NAV", conflict: null
  });
}

export function openTakeMerge(state: RuntimeState, focusedId: string | null) {
  if (state.pendingDirections) {
    if (!resumeDirections(state)) state.toast = "Return to the story to finish your pending draft.";
    return;
  }
  // The server loads both full revisions. Keep the current line until a
  // new sibling is saved, even when both choices are on another branch.
  const payload = state.payload;
  const takes = siblingTakes(payload, focusedId);
  const a = takes.findIndex((take) => take.id === focusedId);
  if (a < 0 || takes.length < 2) {
    state.toast = NEED_SIBLINGS;
    return;
  }
  display(state, { kind: "take-merge", payload, takes, a, b: a === 0 ? 1 : 0, step: "select", draft: "" });
}

function refreshChoices(state: RuntimeState, target: TakeMergeTarget) {
  const previousA = target.takes[target.a]!;
  const previousB = target.takes[target.b]!;
  const sibling = state.payload.nodes.find((part) => part.parentId === previousA.parentId);
  const takes = siblingTakes(state.payload, sibling?.id ?? null);
  target.comparison = undefined;
  target.step = "select";
  if (takes.length < 2) {
    target.unavailable = true;
    state.toast = target.draft ? "Copy your instruction before closing." : NEED_SIBLINGS;
  } else {
    target.payload = state.payload;
    target.takes = takes;
    target.a = Math.max(0, takes.findIndex((take) => take.id === previousA.id));
    const b = takes.findIndex((take) => take.id === previousB.id);
    target.b = b >= 0 && b !== target.a ? b : target.a === 0 ? 1 : 0;
    state.toast = "Story changed. Check A and B before continuing.";
  }
  display(state, target);
}

async function compare(state: RuntimeState, source: AppSource, context: ActionContext, target: TakeMergeTarget) {
  await context.backend.run("comparing takes", async (task) => {
    const controller = new AbortController();
    target.comparing = controller;
    state.abort = { kind: "generation", controller, stopInteractionVersion: null };
    context.repaint();
    try {
      const pair = { takeA: target.takes[target.a]!.id, takeB: target.takes[target.b]!.id };
      const comparison = await source.api.compareTakes(task.storyId, pair, controller.signal, target.payload.aggregateVersion);
      if (controller.signal.aborted || !task.storyCurrent() || state.editor?.target !== target) return;
      target.comparison = comparison;
      display(state, target);
    } catch (error) {
      if (!controller.signal.aborted && task.storyCurrent()) {
        state.toast = error instanceof Error ? error.message : String(error);
        if (apiErrorCode(error) === "revision_conflict") {
          const latest = await source.api.loadStory(task.storyId);
          if (!task.storyCurrent() || state.editor?.target !== target) return;
          adoptSameStoryPayload(state, latest, context.cache);
          target.comparison = undefined;
          if (sameTakeReview(target.payload, state.payload)) {
            target.payload = state.payload;
            state.toast = "Story refreshed. Press c to compare again.";
          } else return refreshChoices(state, target);
          display(state, target);
        }
      }
    } finally {
      if (state.abort?.controller === controller) state.abort = null;
      target.comparing = undefined;
    }
  });
}

/** The pair and comparison are read-only. Only the instruction uses text input. */
export async function takeMergeAction(
  resolved: ResolvedKey, state: RuntimeState, source: AppSource, context: ActionContext,
  editor: InlineEditorSession, target: TakeMergeTarget, close: () => void
): Promise<boolean> {
  const { action, text } = resolved;
  if (action === "scroll-line-up" || action === "scroll-line-down") return false;
  if (target.comparing) {
    if (action === "cancel") target.comparing.abort();
    return true;
  }
  if (action === "cancel") {
    if (target.step === "select") close();
    else {
      if (target.step === "merge") target.draft = editor.composer.text;
      target.step = "select";
      display(state, target);
    }
    return true;
  }
  if (target.unavailable) return !action.startsWith("cursor-") && action !== "copy-selection" && action !== "select-all";
  if (target.step === "select" && action === "input" && (text === "a" || text === "b")) {
    const other = text === "a" ? "b" : "a";
    const previous = target[text];
    target[text] = (previous + 1) % target.takes.length;
    if (target[text] === target[other]) target[other] = previous;
    target.comparison = undefined;
    display(state, target);
    return true;
  }
  const selecting = target.step === "select";
  const comparing = selecting && action === "input" && text === "c";
  const writing = !selecting && action === "save-edit";
  if (!comparing && !writing) {
    if (selecting && action === "input" && (text === "m" || text === "s")) {
      target.step = text === "m" ? "merge" : "synthesize";
      display(state, target);
      return true;
    }
    return target.step !== "merge" && !action.startsWith("cursor-") && action !== "copy-selection"
      && action !== "select-all" && action !== "compose";
  }
  if (target.pendingGenId) {
    if (state.payload.path.some((part) => part.genId === target.pendingGenId)) {
      close();
      state.toast = "The new take was saved.";
    } else state.toast = MERGE_UNCONFIRMED;
    return true;
  }
  if (!sameTakeReview(target.payload, state.payload)) {
    if (target.step === "merge") target.draft = editor.composer.text;
    refreshChoices(state, target);
    return true;
  }
  if (state.connection.down || state.abort || state.stream) {
    state.toast = "Wait for the connection and any running request.";
    return true;
  }
  if (comparing) {
    await compare(state, source, context, target);
    return true;
  }
  const mode = target.step === "merge" ? "merge" : "synthesize";
  const instruction = mode === "merge" ? editor.composer.text.trim() : SYNTHESIS_DIRECTION;
  if (!instruction) {
    state.toast = "Enter a merge instruction.";
    return true;
  }
  await context.backend.run("writing sibling take", async (task) => {
    close();
    const result = await generateTake(
      state, source, context.cache, context.repaint, instruction, target.takes[target.a]!, null, task, context.backend,
      {
        target: { merge: { takeA: target.takes[target.a]!.id, takeB: target.takes[target.b]!.id, mode } },
        reviewedVersion: target.payload.aggregateVersion
      }
    );
    if (!task.storyCurrent()) return;
    if (result.kind === "uncertain" && state.stream?.genId === result.genId) {
      // The visible prose and its save error own the recovery surface.
      target.pendingGenId = result.genId;
      state.pendingDirections = editor;
      return;
    }
    if (result.kind === "failed" || result.kind === "uncertain") {
      // Reload the receipt revision and check for a committed generation.
      try {
        const latest = await source.api.loadStory(task.storyId);
        if (!task.storyCurrent()) return;
        if (!state.stream) adoptSameStoryPayload(state, latest, context.cache);
        if (result.kind === "uncertain" && latest.path.some((part) => part.genId === result.genId)) return;
      } catch (error) {
        if (!task.storyCurrent()) return;
        state.toast = error instanceof Error ? error.message : String(error);
      }
    } else if (result.kind !== "stopped") return;
    if (result.kind === "uncertain") {
      target.pendingGenId = result.genId;
      state.toast = MERGE_UNCONFIRMED;
    } else if (sameTakeReview(target.payload, state.payload)) target.payload = state.payload;
    else {
      target.comparison = undefined;
      state.toast = "Story changed. Copy your instruction and select the takes again.";
    }
    state.pendingDirections = editor;
    resumeDirections(state);
  });
  return true;
}
