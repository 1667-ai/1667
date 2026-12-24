import type { StoryPayload } from "../../shared/types.js";
import { rebasePlacementStops } from "./aside-placement-model.js";
import { trySettlePlacementFromPayload } from "./aside-placement-settle.js";
import { createComposer } from "./composer-model.js";
import { capturePendingDirectDraft } from "./composer-ownership.js";
import {
  reconcileAuthorsNoteEditor,
  reconcileFactEditor,
  reconcileStoryScalarEditor
} from "./editor-reconciliation.js";
import { globalEditor } from "./editor-scope.js";
import { boundedFactSelection, factRows } from "./facts-model.js";
import { retainedFactChange } from "../../shared/fact-dependencies.js";
import { canonicalFactStates } from "../../shared/fact-state.js";
import { createStoryViewModel, rowIndexForNode } from "./model.js";
import { createPrunePlan, createUnusedTakesPrunePlan } from "./prune-model.js";
import { applyOpeningFocus } from "./reading-position.js";
import {
  factConsistencyRunForStory,
  retainFactConsistencyFailure,
  takeFactConsistencyFailureForStory
} from "./fact-consistency-guard.js";
import {
  flushReadingPositionPersist,
  rememberFocus
} from "./reading-position-persist.js";
import { abortPendingSearch, retireSearch } from "./search-request.js";
import {
  paletteSessionReturningTo,
  restorePaletteSession,
  retargetPaletteSession
} from "./palette-owner.js";
import type { RuntimeState } from "./state.js";
import { followStoryViewport } from "./viewport-intent.js";
import { reconcileWrapCache } from "./wrap-invalidation.js";
import type { ProseStyle, WrapCache } from "./wrap.js";

type ProseWrapCache = WrapCache<ProseStyle>;

interface StoryFocus {
  rowId: string | null;
  index: number;
}

/** Capture logical focus before changing the rows beneath it. */
export function captureStoryFocus(state: RuntimeState): StoryFocus {
  const view = createStoryViewModel(state.payload, state.stream);
  return { rowId: view.rows[state.focusIndex]?.id ?? null, index: state.focusIndex };
}

/** Preserve the same logical row when possible; otherwise keep focus valid. */
export function restoreStoryFocus(state: RuntimeState, focus: StoryFocus): ReturnType<typeof createStoryViewModel> {
  const view = createStoryViewModel(state.payload, state.stream);
  const matchingIndex = focus.rowId === null ? -1 : view.rows.findIndex((row) => row.id === focus.rowId);
  state.focusIndex = matchingIndex >= 0
    ? matchingIndex
    : Math.max(0, Math.min(focus.index, view.rows.length - 1));
  return view;
}

function reconcileFactReview(state: RuntimeState, payload: StoryPayload, savedFactId?: string | null) {
  const previous = state.factDependencies?.change ?? null;
  const change = retainedFactChange(state.payload, payload, previous, savedFactId);
  if (change !== previous) {
    state.factDependencies?.pending?.abort();
    if (change) state.factDependencies = { change, cursor: 0 };
    else delete state.factDependencies;
    if (state.mode === "FACT-DEPENDENCIES") state.mode = "NAV";
  }
}

/** Adopt an authoritative revision of the open story without reviving the
 * action's launch-time focus. This validity reconciliation is unconditional:
 * later input may move focus, but it may never leave an out-of-range index.
 * Wrap-cache reconciliation is equally unconditional: adoption is the one
 * boundary that knows the previous and the next payload at once, so it, not
 * the calling action, decides which cached parts survive. */
export function adoptSameStoryPayload(
  state: RuntimeState,
  payload: StoryPayload,
  cache: ProseWrapCache,
  savedFactId?: string | null
): ReturnType<typeof createStoryViewModel> {
  const focus = captureStoryFocus(state);
  const facts = state.facts;
  const oldPathIds = state.payload.path.map(({ id }) => id);
  const dossierStateId = facts?.dossier === null || facts?.dossier === undefined
    ? null
    : (() => {
        const fact = state.payload.facts.find(({ id }) => id === facts.dossier?.factId);
        return fact === undefined
          ? null
          : canonicalFactStates(fact)[facts.dossier.stateIndex]?.id ?? null;
      })();
  const factSelection = facts === null
    ? null
    : boundedFactSelection(
        state.payload.facts,
        facts,
        facts.query,
        oldPathIds,
        facts.scopeFilter ?? "everywhere"
      );
  const factId = facts === null || factSelection === null
    ? null
    : factRows(
        state.payload.facts,
        factSelection.selectedTag,
        facts.query,
        oldPathIds,
        facts.scopeFilter ?? "everywhere"
      )[factSelection.cursor]?.id ?? null;
  const commands = state.commands?.view === "tags" ? state.commands : null;
  const tagNodeId = commands === null ? null : state.payload.tags[commands.cursor]?.nodeId ?? null;
  const chapters = state.chapters;
  const chapterRows = chapters === null ? [] : createStoryViewModel(state.payload).chapters;
  const chapter = chapters === null
    ? null
    : chapterRows[Math.max(0, Math.min(chapterRows.length - 1, chapters.cursor))] ?? null;

  reconcileWrapCache(cache, state.payload, payload);
  reconcileFactReview(state, payload, savedFactId);
  // Active Aside, or the surface Placement retains while it owns the screen.
  const retainedAside = state.aside?.storyId === payload.id
    ? state.aside
    : state.placement?.returnAside.storyId === payload.id
    ? state.placement.returnAside
      : null;
  if (retainedAside !== null) {
    retainedAside.storyTitle = payload.title;
  }
  state.payload = payload;
  // The page-cell map belongs to the revision that was just replaced. Clear
  // it before the next frame so a Facts panel cannot reuse coordinates from
  // edited prose as if they were the current story selection.
  state.storySelectionProjection = null;
  clearAdoptedStorySelection(state);
  const view = restoreStoryFocus(state, focus);
  reconcilePlacementStops(state, view);

  if (facts !== null && state.facts === facts) {
    const pathIds = payload.path.map(({ id }) => id);
    Object.assign(
      facts,
      boundedFactSelection(payload.facts, facts, facts.query, pathIds, facts.scopeFilter ?? "everywhere")
    );
    const rows = factRows(
      payload.facts,
      facts.selectedTag,
      facts.query,
      pathIds,
      facts.scopeFilter ?? "everywhere"
    );
    const preservedIndex = factId === null ? -1 : rows.findIndex((fact) => fact.id === factId);
    if (preservedIndex >= 0) facts.cursor = preservedIndex;
    if (facts.dossier !== null && facts.dossier !== undefined) {
      const dossierFact = payload.facts.find(({ id }) => id === facts.dossier?.factId);
      if (dossierFact === undefined) {
        facts.dossier = null;
      } else {
        const nextStates = canonicalFactStates(dossierFact);
        const stateIndex = dossierStateId === null
          ? facts.dossier.stateIndex
          : nextStates.findIndex(({ id }) => id === dossierStateId);
        facts.dossier.stateIndex = Math.max(
          0,
          Math.min(nextStates.length - 1, stateIndex < 0 ? 0 : stateIndex)
        );
      }
    }
  }
  if (commands !== null && state.commands === commands && commands.view === "tags") {
    const preservedIndex = tagNodeId === null
      ? -1
      : payload.tags.findIndex((tag) => tag.nodeId === tagNodeId);
    commands.cursor = preservedIndex >= 0
      ? preservedIndex
      : Math.min(commands.cursor, Math.max(0, payload.tags.length - 1));
  }
  if (chapters !== null && state.chapters === chapters) {
    const rows = view.chapters;
    const preservedIndex = chapter === null
      ? -1
      : rows.findIndex((candidate) => chapter.openingBreakId === null
        ? candidate.openingBreakId === null
        : candidate.openingBreakId === chapter.openingBreakId);
    chapters.cursor = preservedIndex >= 0
      ? preservedIndex
      : Math.min(chapters.cursor, Math.max(0, rows.length - 1));
  }
  reconcileStoryActions(state, view);
  reconcileMapNavigation(state, payload);
  retireSearchResults(state);
  reconcileStoryBoundIntent(state, view);
  return view;
}

/** Search answers the story as it was when the query ran. An authoritative
 * payload replaces that story, so the hits stop describing it: prose that now
 * exists is missing from them, and a rewrite can keep a node id while replacing
 * every word the query matched. Retire them and let the next keystroke ask
 * again, rather than leaving `enter` pointed at text that has moved.
 *
 * A request still in flight is abandoned here as well. Its reply will fail the
 * ownership fence and never run a handler, so nothing else would ever clear the
 * pending state and the pane would read `searching…` until the next keystroke. */
function retireSearchResults(state: RuntimeState): void {
  if (state.search !== null) retireSearch(state.search);
}

/** Re-anchor an open part menu by semantic identity, or close it if its
 * virtual/real target disappeared underneath the rendered row. */
export function reconcileStoryActions(
  state: RuntimeState,
  view = createStoryViewModel(state.payload, state.stream)
): void {
  const actions = state.actions;
  if (actions === null) return;
  if (rowIndexForNode(view, actions.partId) >= 0) return;
  state.actions = null;
  const palette = paletteSessionReturningTo(state, "ACTIONS");
  if (palette !== null) retargetPaletteSession(state, palette, "NAV");
  if (state.mode === "ACTIONS") state.mode = "NAV";
}

/** Rebase Placement destinations onto the newly adopted same-story payload.
 * When the singular unresolved createNode guard matches an authoritative node,
 * settle Placement (or a detached guard) instead of admitting a duplicate write. */
function reconcilePlacementStops(
  state: RuntimeState,
  view: ReturnType<typeof createStoryViewModel>
): void {
  // Active Placement settlement moves focus onto the created Part. Persist
  // that landing once here (adoption owns recovery settlement I/O; the pure
  // settle helper does not). Detached guard settlement does not move focus.
  const activePlacement = state.mode === "PLACE" && state.placement !== null;
  if (trySettlePlacementFromPayload(state, state.payload)) {
    if (activePlacement) rememberFocus(state, state);
    return;
  }
  const placement = state.placement;
  if (placement === null || state.mode !== "PLACE") return;
  rebasePlacementStops(placement, state.payload);
  const stop = placement.stops[placement.cursor];
  if (stop === undefined) return;
  const partId = stop.kind === "take" ? stop.partId : stop.leafId;
  const index = rowIndexForNode(view, partId);
  if (index >= 0) {
    state.focusIndex = index;
    followStoryViewport(state);
  }
}

/** Keep story-bound navigation and inspection ids aligned with rendered nodes. */
export function reconcileMapNavigation(state: RuntimeState, payload = state.payload): void {
  const nodeIds = new Set(payload.nodes.map(({ id }) => id));
  if (state.stream !== null && !state.stream.append) nodeIds.add(state.stream.targetId);
  state.expandedPromptIds = new Set(
    [...state.expandedPromptIds].filter((nodeId) => nodeIds.has(nodeId))
  );
  state.expandedThoughtIds = new Set(
    [...state.expandedThoughtIds].filter((nodeId) => nodeIds.has(nodeId))
  );
  const map = state.map;
  if (map === null) return;
  const fallbackId = payload.path.at(-1)?.id ?? null;
  if (fallbackId === null) {
    state.map = null;
    const palette = paletteSessionReturningTo(state, "MAP");
    if (palette !== null) retargetPaletteSession(state, palette, "NAV");
    if (state.mode === "MAP") state.mode = "NAV";
    return;
  }
  if (!nodeIds.has(map.pathCursorId)) map.pathCursorId = fallbackId;
  if (map.treeCursorId !== null && !nodeIds.has(map.treeCursorId)) map.treeCursorId = fallbackId;
  map.rowIds = map.rowIds.filter((nodeId) => nodeIds.has(nodeId));
  map.openedColdFolds = new Set(
    [...map.openedColdFolds].filter((nodeId) => nodeIds.has(nodeId))
  );
}

/** Adopt a recovery or forced-replacement snapshot. Same-story interactions
 * are reconciled by semantic target; a different story keeps only safe input. */
export function adoptReconciliationSnapshot(
  state: RuntimeState,
  payload: StoryPayload,
  cache: ProseWrapCache,
  options: { discardedLibrary?: NonNullable<RuntimeState["library"]> } = {}
): void {
  if (state.payload.id === payload.id) {
    adoptSameStoryPayload(state, payload, cache);
    state.undo = [];
    return;
  }

  const retakePrompt = state.retakePrompt;
  const dormantRetake = state.pendingGenerationDraft?.kind === "retake"
    ? state.pendingGenerationDraft.retakePrompt
    : null;
  const retainedPendingText = state.pendingGenerationDraft?.restored === true
    && state.composer.text === state.pendingGenerationDraft.text
    ? state.pendingGenerationDraft.text
    : null;
  const composer = state.composer;
  const composerScrollTop = state.composerScrollTop;
  // A retake target cannot cross stories. Promote whichever editor is visible
  // to Direct and shelve every other editor buffer in recall history.
  const retakeSession = retakePrompt ?? dormantRetake;
  const shelvedCandidates: Array<string | null> = [state.historyDraft];
  if (retakeSession !== null) {
    shelvedCandidates.push(
      retakeSession.returnState.historyDraft,
      retakeSession.returnState.composer.text,
      retakeSession.composer.text
    );
  }
  const shelvedDrafts = shelvedCandidates.filter((text, index, drafts): text is string =>
    text !== null && text.length > 0 && text !== composer.text && drafts.indexOf(text) === index);
  const mode = state.mode;
  const quitArmed = state.quitArmed;
  const paletteReturnMode = mode === "COMMANDS"
    ? state.commands?.returnMode ?? null
    : null;
  const library = (mode === "LIBRARY" || paletteReturnMode === "LIBRARY")
    && state.library !== null
    && state.library !== options.discardedLibrary
    // A suspended palette has no Library owner to restore unless the user
    // left an active prompt/filter behind. This also lets an intentional
    // delete/fallback, whose prompt was cleared by catalog publication, fall
    // back to NAV instead of reviving an empty Library shell.
    && (mode !== "COMMANDS" || state.library.prompt !== null)
    ? state.library
    : null;
  const retainedGlobalEditor = globalEditor(state)
    ?? (paletteReturnMode === "EDITOR"
      && state.editor?.kind === "document"
      && state.editor.target.kind === "settings-prompt"
      && state.settings === state.editor.target.owner
      ? state.editor
      : null);
  const retainedSettings = state.settings?.profileTransfer === null
    && (mode === "SETTINGS"
      || paletteReturnMode === "SETTINGS"
      || retainedGlobalEditor !== null)
    ? state.settings
    : null;
  const editorScrollTop = state.editorScrollTop;
  const commands = mode === "COMMANDS"
    ? state.commands
    : null;
  // A tag-manager delete arm names a node in the previous story. Preserve the
  // palette context, but always require a fresh confirmation after adoption.
  if (commands !== null) commands.deleteArmedTagNodeId = null;

  adoptStoryState(state, payload, cache);
  // Destination story keeps its stored opening focus from adoptStoryState.
  // Reusing the previous story's numeric row index would land on an arbitrary
  // part of an unrelated layout.
  state.composer = composer;
  state.composerScrollTop = composerScrollTop;
  state.pendingGenerationDraft = retainedPendingText === null
    ? null
    : { ...capturePendingDirectDraft(state, retainedPendingText), restored: true };
  if (shelvedDrafts.length > 0) {
    state.history = shelvedDrafts;
    state.historyIndex = state.history.length;
  }
  state.quitArmed = quitArmed;

  if (mode === "COMPOSE") {
    state.mode = "COMPOSE";
  } else {
    // Restore the underlying owner once. A palette then layers its exact
    // session on top when that owner still has a valid return route.
    const restoredOwner = paletteReturnMode === "COMPOSE"
      ? "COMPOSE"
      : restoreStoryOwner(
        state,
        retainedSettings,
        retainedGlobalEditor,
        editorScrollTop,
        library,
        commands !== null && paletteReturnMode === "LIBRARY"
      );
    if (commands !== null && restoredOwner !== null && restoredOwner === paletteReturnMode) {
      if (restoredOwner === "COMPOSE") commands.selection = null;
      restorePaletteSession(state, commands, restoredOwner);
    } else if (restoredOwner !== null) {
      state.mode = restoredOwner;
    } else if (commands !== null) {
      // A different-story adoption clears every story-bound surface. Keep the
      // exact palette session visible, but never let it return to an owner that
      // belonged to the replaced story or carry its captured selection across
      // the boundary.
      commands.selection = null;
      restorePaletteSession(state, commands, "NAV");
    } else if (mode === "KEYS") {
      state.mode = "KEYS";
    }
  }
}

type RetainedStoryOwner = "COMPOSE" | "EDITOR" | "LIBRARY" | "SETTINGS";

/** Restore the one story-independent or catalog owner that survived adoption. */
function restoreStoryOwner(
  state: RuntimeState,
  retainedSettings: NonNullable<RuntimeState["settings"]> | null,
  retainedGlobalEditor: RuntimeState["editor"],
  editorScrollTop: number,
  library: NonNullable<RuntimeState["library"]> | null,
  discardInvalidLibrary: boolean
): RetainedStoryOwner | null {
  if (retainedGlobalEditor !== null && retainedSettings !== null) {
    state.settings = retainedSettings;
    state.editor = retainedGlobalEditor;
    state.editorScrollTop = editorScrollTop;
    return "EDITOR";
  }
  if (library !== null) {
    const targetId = library.prompt?.kind === "filter"
      ? undefined
      : library.prompt?.targetId;
    const targetValid = targetId === undefined
      || library.stories.some((story) => story.id === targetId);
    if (!targetValid) {
      library.prompt = null;
      if (discardInvalidLibrary) return null;
    }
    state.library = library;
    return "LIBRARY";
  }
  if (retainedSettings !== null) {
    state.settings = retainedSettings;
    return "SETTINGS";
  }
  return null;
}

/** An authoritative call may settle while local input keeps moving. Revalidate
 * the interaction live at adoption time instead of discarding a newer prompt
 * or leaving a destructive confirmation aimed at vanished state. */
function reconcileStoryBoundIntent(
  state: RuntimeState,
  view: ReturnType<typeof createStoryViewModel>
): void {
  reconcileFactEditor(state);
  reconcileAuthorsNoteEditor(state);
  reconcileStoryScalarEditor(state);
  const prune = state.prune;
  if (prune?.kind === "subtree") {
    const refreshed = createPrunePlan(state.payload, prune.nodeId);
    if (refreshed === null) state.prune = null;
    else Object.assign(prune, refreshed);
  } else if (prune?.kind === "unused-takes") {
    const refreshed = createUnusedTakesPrunePlan(state.payload);
    if (refreshed === null) state.prune = null;
    else Object.assign(prune, refreshed);
  }

  const tag = state.tag;
  const tagNode = tag === null
    ? null
    : state.payload.nodes.find(({ id }) => id === tag.nodeId) ?? null;
  const existingTag = tag === null
    ? null
    : state.payload.tags.find(({ nodeId }) => nodeId === tag.nodeId) ?? null;
  const tagValid = tag !== null
    && tagNode !== null
    && (tagNode.activeChildId === null || existingTag !== null);
  if (tagValid) {
    tag.existing = existingTag !== null;
    if (tag.returnMode === "MAP" && state.map === null) tag.returnMode = "NAV";
  } else {
    const returnMode = tag?.returnMode ?? "NAV";
    state.tag = null;
    const fallbackMode = returnMode === "MAP" && state.map !== null ? "MAP" : "NAV";
    const palette = paletteSessionReturningTo(state, "TAG");
    if (palette !== null) retargetPaletteSession(state, palette, fallbackMode);
    if (state.mode === "TAG") {
      state.mode = fallbackMode;
    }
  }

  const breakIds = new Set(state.payload.chapterBreaks.map(({ id }) => id));
  const focusedRow = view.rows[state.focusIndex];
  if (state.chapterDeleteArmedId !== null
    && (focusedRow?.kind !== "chapter-divider" || focusedRow.break.id !== state.chapterDeleteArmedId)) {
    state.chapterDeleteArmedId = null;
  }
  if (state.chapters !== null) {
    const rename = state.chapters.rename;
    // Chapter one's rename targets no break, so no break can disappear from
    // under it. Only a break-backed rename is dropped when its break goes.
    if (rename !== null && rename.breakId !== null && !breakIds.has(rename.breakId)) {
      state.chapters.rename = null;
    }
    if (state.chapters.deleteArmedId !== null && !breakIds.has(state.chapters.deleteArmedId)) {
      state.chapters.deleteArmedId = null;
    }
  }
  const facts = state.facts;
  if (facts !== null && facts.deleteArmedId !== null
    && !state.payload.facts.some(({ id }) => id === facts.deleteArmedId)) {
    facts.deleteArmedId = null;
  }

  const editor = state.editor;
  if (editor !== null) {
    const target = editor.target;
    const targetExists = (target.kind === "settings-prompt"
        && state.settings === target.owner)
      || (target.kind === "fact" && (target.factId === null
        || state.payload.facts.some(({ id }) => id === target.factId)))
      || (target.kind === "part"
        && state.payload.nodes.some(({ id }) => id === target.node.id))
      || (target.kind === "new-part" && (target.savedNode === null
        || state.payload.nodes.some(({ id }) => id === target.savedNode?.id)))
      || (target.kind === "human-take"
        && state.payload.nodes.some(({ id }) =>
        id === (target.savedNode ?? target.node).id))
      || (target.kind === "chapter-summary"
        && state.payload.nodes.some(({ id }) => id === target.summaryId))
      || target.kind === "directions"
      || target.kind === "take-merge"
      || target.kind === "authors-note"
      || target.kind === "story-scalar";
    if (!targetExists) {
      if (editor.kind === "document" && editor.composer.text !== editor.initial
        && (target.kind === "part" || target.kind === "human-take" || target.kind === "new-part"
          || target.kind === "chapter-summary")) {
        editor.conflict = {
          message: (target.kind === "chapter-summary" ? "Summary" : "Part") + " deleted · copy your draft before closing the editor",
          resolution: "copy", armed: false
        };
        state.toast = editor.conflict.message;
        return;
      }
      state.textActions = null;
      state.editor = null;
      state.editorScrollTop = 0;
      state.editorScrollDetached = false;
      const fallbackMode = editor.returnMode === "FACTS" && state.facts !== null
        ? "FACTS"
        : editor.returnMode === "MAP" && state.map !== null ? "MAP" : "NAV";
      const palette = paletteSessionReturningTo(state, "EDITOR");
      if (palette !== null) retargetPaletteSession(state, palette, fallbackMode);
      if (state.mode === "EDITOR") {
        state.mode = fallbackMode;
      }
    }
  }
}

/** Replace the authoritative story and discard every interaction frozen
 * against the previous payload. Global visual preferences remain intact.
 * The wrap cache goes through the same boundary as every adoption: a
 * replacement that is still the open story keeps its unchanged parts. */
export function adoptStoryState(state: RuntimeState, payload: StoryPayload, cache: ProseWrapCache): void {
  const changingStory = state.payload.id !== payload.id;
  // Durably leave the previous story's position before replacing focus.
  flushReadingPositionPersist();
  reconcileWrapCache(cache, state.payload, payload);
  reconcileFactReview(state, payload);
  state.payload = payload;
  // A story switch replaces the page buffer and its semantic cell map. The
  // next NAV frame must build a fresh projection for the new story.
  state.storySelectionProjection = null;
  clearAdoptedStorySelection(state);
  state.uncertainFirstTakeStoryId = null;
  state.focusIndex = applyOpeningFocus(payload, state.readingPositions);
  state.mode = "NAV";
  state.composer = createComposer();
  state.editor = null;
  state.retakePrompt = null;
  state.request = null;
  state.stream = null;
  state.abort = null;
  state.undo = [];
  state.history = [];
  state.historyIndex = 0;
  state.historyDraft = null;
  state.pendingGenerationDraft = null;
  state.pendingDirections = undefined;
  state.composerClaimEpoch += 1;
  state.freshLandedAt = new Map();
  state.map = null;
  // Dropping the search state would strand the scan behind it: the reply is
  // discarded either way, but the reading has to stop too.
  if (state.search !== null) abortPendingSearch(state.search);
  state.search = null;
  state.contextMeterExpanded = false;
  state.prune = null;
  state.tag = null;
  state.chapters = null;
  state.expandedChapterSummaryIds = new Set();
  state.expandedPromptIds = new Set();
  state.expandedThoughtIds = new Set();
  // A node id names one immutable take, so a stale cache entry from the
  // previous story could never collide with a real id in this one — cleared
  // anyway so the map does not grow forever across a long library session.
  state.thoughts = new Map();
  state.chapterDeleteArmedId = null;
  state.actions = null;
  state.textActions = null;
  state.library = null;
  state.facts = null;
  state.commands = null;
  if (changingStory) {
    const retainedFact = state.factConsistency;
    if (retainedFact !== null && retainedFact !== undefined) {
      retainFactConsistencyFailure(state, retainedFact);
    }
    const returningFactRun = factConsistencyRunForStory(state, payload.id)
      ?? takeFactConsistencyFailureForStory(state, payload.id);
    if (returningFactRun === null) {
      state.factConsistency = null;
    } else {
      returningFactRun.returnMode = "NAV";
      state.factConsistency = returningFactRun;
      if (returningFactRun.surface.phase === "confirm"
        && returningFactRun.surface.failure !== undefined) {
        state.toast = "Fact consistency failed · " + returningFactRun.surface.failure;
      }
    }
  }
  state.card = null;
  state.archive = null;
  state.settings = null;
  state.summary = null;
  state.chapterSummary = null;
  // Active Placement is UI-bound: drop it with the other interaction freezes.
  // unresolvedPlacement is a singular story-bound mutation guard: navigation
  // must not discard it. Settlement runs only when this payload is that story.
  state.placement = null;
  if (changingStory) state.aside = null;
  state.hitRows = [];
  followStoryViewport(state);
  state.lastViewportStart = 0;
  state.composerScrollTop = 0;
  state.editorScrollTop = 0;
  state.editorScrollDetached = false;
  state.quitArmed = false;
  // Returning to the guarded story with an authoritative payload may settle it.
  trySettlePlacementFromPayload(state, payload);
}

/** Invalidate every copy of a story selection at the payload boundary.
 *  Facts keeps one copy for the panel, and the command palette keeps another
 *  while it is open over that panel. Both describe the replaced revision. */
function clearAdoptedStorySelection(state: RuntimeState): void {
  if (state.facts !== null && "storySelection" in state.facts) {
    state.facts.storySelection = null;
  }
  if (state.mode === "COMMANDS" && state.commands?.returnMode === "FACTS") {
    state.commands.selection = null;
  }
}
