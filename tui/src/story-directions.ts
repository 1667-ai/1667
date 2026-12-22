import { selectedAdvisorTake } from "../../client/fact-state-review.js";
import { sameAdvisorLine, writeDirections, type DirectionChoice } from "../../shared/story-advisors.js";
import { storyAggregateVersionIsAtLeast } from "../../shared/story-aggregate-version.js";
import type { ActionContext } from "./action-context.js";
import { apiErrorCode } from "./api-error.js";
import type { AppSource } from "./app.js";
import {
  composerLineStart, composerPosition, createComposer, insertComposerText, moveComposerTo, type ComposerState
} from "./composer-model.js";
import { openInlineEditor } from "./editor-open.js";
import { blockFactConsistencyCheck } from "./fact-consistency-guard.js";
import { paletteOpeningPartId } from "./facts-command-context.js";
import { requestFactSuggestions } from "./fact-suggestions.js";
import { generateTake } from "./generation-action.js";
import { isPlainNavigation } from "./keys.js";
import { createStoryViewModel, rowIndexForNode } from "./model.js";
import type { InlineEditorSession, InlineEditorTarget, RuntimeState } from "./state.js";
import { adoptSameStoryPayload } from "./story-adoption.js";
import { refreshGenerationSettings, refreshRejectedContext } from "./runtime-settings.js";

type DirectionTarget = Extract<InlineEditorTarget, { kind: "directions" }>;

function directionEditor(target: DirectionTarget, choices: readonly DirectionChoice[]): InlineEditorSession {
  const initial = choices.map(({ direction, selected }) => (selected ? "[x] " : "[ ] ") + direction).join("\n");
  const composer = createComposer(initial);
  const retry = choices.findIndex((choice) => choice.selected);
  moveComposerTo(composer, composerLineStart(composer, Math.max(retry, 0)) + 4);
  return {
    kind: "document", target, composer, initial, title: "suggested directions", placeholder: "[x] one direction per line",
    returnMode: "NAV", conflict: null
  };
}

export function resumeDirections(state: RuntimeState): boolean {
  const pending = state.pendingDirections;
  if (!pending || (pending.target.kind !== "directions" && pending.target.kind !== "take-merge")) return false;
  if (pending.target.payload.id !== state.payload.id) {
    state.pendingDirections = undefined;
    return false;
  }
  if (!isPlainNavigation(state) || state.abort || state.stream) return false;
  state.pendingDirections = undefined;
  openInlineEditor(state, pending);
  return true;
}

export async function openDirections(
  state: RuntimeState, source: AppSource, context: ActionContext, parentId = paletteOpeningPartId(state)
): Promise<void> {
  if (resumeDirections(state)) return;
  if (blockFactConsistencyCheck(state)) return;
  if (state.connection.down) {
    state.toast = "offline · reading still works";
    return;
  }
  const payload = state.payload;
  if (payload.path.length && !payload.path.some((part) => part.id === parentId)) {
    state.toast = "Select a part on the current story line first.";
    return;
  }
  await context.backend.run("asking advisors", async (task) => {
    const controller = new AbortController();
    state.abort = { kind: "generation", controller, stopInteractionVersion: null };
    state.mode = "NAV";
    state.toast = "Asking three advisors… · esc stops";
    context.repaint();
    try {
      const suggestions = await source.api.suggestDirections(task.storyId, parentId, controller.signal, payload.aggregateVersion);
      if (controller.signal.aborted || !task.storyCurrent() || payload !== state.payload) return;
      state.pendingDirections = directionEditor(
        { kind: "directions", parentId, payload, advisors: suggestions.map(({ advisor }) => advisor) },
        suggestions.map((item) => ({ ...item, selected: false })));
    } catch (error) {
      if (!controller.signal.aborted && task.storyCurrent()) {
        if (apiErrorCode(error) === "revision_conflict") {
          const current = await source.api.loadStory(task.storyId);
          if (!task.storyCurrent() || controller.signal.aborted) return;
          adoptSameStoryPayload(state, current, context.cache);
        }
        state.toast = error instanceof Error ? error.message : String(error);
        await refreshRejectedContext(state, source, error);
      }
    } finally {
      if (state.abort?.controller === controller) state.abort = null;
      if (state.toast === "Asking three advisors… · esc stops") state.toast = null;
      resumeDirections(state);
    }
  });
}

export function toggleDirection(composer: ComposerState): void {
  const { line } = composerPosition(composer);
  const start = composerLineStart(composer, line);
  const text = composer.text.split("\n")[line] ?? "";
  const marker = /^\[([ xX])\]/.exec(text);
  const cursor = composer.cursor;
  moveComposerTo(composer, start);
  if (marker) moveComposerTo(composer, start + 3, true);
  insertComposerText(composer, !marker ? "[x] " : marker[1] === " " ? "[x]" : "[ ]");
  moveComposerTo(composer, cursor + (marker ? 0 : 4));
}

export async function continueDirections(
  state: RuntimeState, source: AppSource, context: ActionContext, target: DirectionTarget, text: string,
  close: () => void
): Promise<void> {
  const lines = text.split("\n");
  if (lines.length !== target.advisors.length || lines.some((line) => !/^\[[ xX]\]/.test(line))) {
    state.toast = "Keep three lines. Start each line with [ ] or [x].";
    return;
  }
  const choices = lines.map((line, index) => ({
    advisor: target.advisors[index]!, direction: line.slice(3).trim(), selected: /^\[x\]/i.test(line)
  }));
  if (!choices.some((item) => item.selected) || choices.some((item) => item.selected && !item.direction)) {
    state.toast = "Select one to three nonempty lines with ctrl+o.";
    return;
  }
  const path = state.payload.path;
  const validParent = target.sibling
    ? path.at(-1)?.id === target.sibling.id && target.sibling.parentId === target.parentId
    : target.parentId === null ? path.length === 0 : path.some((part) => part.id === target.parentId);
  const original = target.payload.aggregateVersion;
  const current = state.payload.aggregateVersion;
  const unchanged = target.payload === state.payload || (original && current
    && storyAggregateVersionIsAtLeast(original, current) && storyAggregateVersionIsAtLeast(current, original)
    && sameAdvisorLine(target.payload, state.payload));
  if (target.inactiveNotice || !unchanged || !validParent) {
    state.toast = target.inactiveNotice ?? "Story changed. Copy your edits and ask the advisors again.";
    return;
  }
  if (state.connection.down || state.abort !== null || state.stream !== null) {
    state.toast = "Wait for the connection and any running request.";
    return;
  }
  await context.backend.run("generating sibling takes", async (task) => {
    if (!source.demo && source.settingsView.dataFormat === 2) {
      const before = state.payload;
      await refreshGenerationSettings(state, source);
      if (!task.storyCurrent() || state.payload !== before || state.connection.down
        || state.editor?.target !== target || state.editor.composer.text !== text) return;
    }
    close();
    if (!target.sibling && target.parentId !== null) {
      state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), target.parentId);
    }
    let reviewed = state.payload;
    let savedElsewhere = false;
    let completed: typeof reviewed | undefined;
    const reviewSelectedTake = () => {
      if (!task.storyCurrent()) return;
      const take = selectedAdvisorTake(completed, state.payload);
      if (take) requestFactSuggestions(state, source, state.payload, take, context.backend, context.repaint);
    };
    const slots = source.settingsView.dataFormat === 2 ? source.settingsView.effectiveProseSlots : undefined;
    const retry = await writeDirections(choices, target.parentId, target.sibling ?? null, async (instruction, sibling, _index, preceding) => {
      const result = await generateTake(
        state, source, context.cache, context.repaint, instruction, sibling, null, task, undefined,
        preceding ? { target: { advisorDirections: preceding }, reviewedVersion: reviewed.aggregateVersion } : undefined
      );
      savedElsewhere = result.kind === "inactive";
      if ("part" in result) {
        if (!sameAdvisorLine(reviewed, state.payload, target.parentId)) return { kind: "inactive", partial: result.kind === "partial" };
        reviewed = state.payload;
        completed = result.kind === "written" ? result.payload : undefined;
      }
      return result;
    }, slots);
    if (!retry) return reviewSelectedTake();
    if (!task.storyCurrent()) return;
    // A provider refusal advances the persisted revision even without a new
    // part. Refresh the worker client's held version before the next submit.
    try {
      const current = await source.api.loadStory(task.storyId);
      if (!task.storyCurrent()) return;
      adoptSameStoryPayload(state, current, context.cache);
      reviewSelectedTake();
    } catch (error) {
      if (!task.storyCurrent()) return;
      state.toast = error instanceof Error ? error.message : String(error);
    }
    const leaf = state.payload.path.at(-1);
    const sibling = retry.pendingGenId && leaf?.genId === retry.pendingGenId ? leaf : retry.sibling;
    if (retry.pendingGenId && sibling === retry.sibling) {
      state.toast = "Check the last take before you retry. Only unsent directions are selected.";
    }
    const inactive = retry.inactive || !sameAdvisorLine(reviewed, state.payload,
      sibling === retry.sibling ? undefined : target.parentId);
    const inactiveNotice = !inactive ? undefined : savedElsewhere
      ? "Saved on another line. See the map. Copy edits and ask again."
      : "The active line changed. Copy your edits and ask the advisors again.";
    if (inactiveNotice) state.toast = inactiveNotice;
    state.pendingDirections = directionEditor(
      { ...target, payload: state.payload, ...(sibling && { sibling }), inactiveNotice }, retry.choices);
    resumeDirections(state);
  });
}
