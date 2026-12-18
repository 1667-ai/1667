import type { KeyEvent } from "@opentui/core";
import { tokenRetakeTarget } from "../../client/api.js";
import { MERGE_TOKEN_NOTICE } from "../../shared/take-merge.js";
import {
  STALE_TOKEN_RECORD, tokenRecordMatches, tokenRouteRefusal, tokenRows, tokenSelectionRefusal, visibleTokenRecord
} from "../../shared/token-continuation.js";
import { generate, generationBusy } from "./generation-action.js";
import { blockFactConsistencyCheck } from "./fact-consistency-guard.js";
import type { TokenProbabilityRecord } from "../../shared/token-probabilities.js";
import type { ActionContext } from "./action-context.js";
import type { AppSource } from "./app.js";
import type { ResolvedKey } from "./keys.js";
import { createStoryViewModel, rowPart, type StoryPart } from "./model.js";
import type { RuntimeState, TokenProbabilitiesViewerState } from "./state.js";
import { resolveTokenProbabilityEmptyReason } from "./token-probabilities-model.js";

/** Open the token probability viewer on the focused story part
 *  (issue #291 phase 4). `l` for "logprobs" — the word the header shows. */
export async function openTokenProbabilities(
  state: RuntimeState,
  source: AppSource,
  context: ActionContext
): Promise<void> {
  const part = rowPart(createStoryViewModel(state.payload, state.stream), state.focusIndex);
  if (part === null) return;
  await showTake(state, source, context, part);
}

/** Local state only: unlike NAV's own focus, `nodeId` does not travel back
 *  onto `state.focusIndex` when the viewer closes — the same choice the
 *  request viewer's own `cursor` makes for the message it is looking at.
 *  The viewer only ever opens from NAV (both `openTokenProbabilities` call
 *  sites run under that mode), so closing it always lands back on NAV — no
 *  return mode to carry in state for it. */
export function closeTokenProbabilities(state: RuntimeState): void {
  const probs = state.probs;
  if (probs === null) return;
  state.mode = "NAV";
  state.probs = null;
}

export function resolveTokenProbabilitiesKey(key: KeyEvent): ResolvedKey {
  if (key.name === "return" && !key.ctrl && !key.meta && !key.shift) return { action: "apply" };
  if (key.name === "left") return { action: "take-previous" };
  if (key.name === "right") return { action: "take-next" };
  if (key.name === "up") return { action: "focus-previous" };
  if (key.name === "down") return { action: "focus-next" };
  if (key.name === "tab") return { action: "next-part" };
  return { action: "none" };
}

export async function tokenProbabilitiesAction(
  resolved: ResolvedKey,
  state: RuntimeState,
  source: AppSource,
  context: ActionContext
): Promise<void> {
  const probs = state.probs;
  if (probs === null) return;
  if (resolved.action === "cancel") { closeTokenProbabilities(state); return; }
  if (resolved.action === "take-previous") { moveToken(probs, -1); return; }
  if (resolved.action === "take-next") { moveToken(probs, 1); return; }
  if (resolved.action === "focus-previous") { moveAlternative(probs, -1); return; }
  if (resolved.action === "focus-next") { moveAlternative(probs, 1); return; }
  if (resolved.action === "apply" && probs.record !== null) {
    const part = state.payload.path.find((node) => node.id === probs.nodeId);
    const step = probs.record.steps[probs.tokenIndex];
    if (!part || !step || part.role === "summary") return;
    const row = tokenRows(probs.record, probs.tokenIndex, probs.expanded)[probs.altIndex];
    if (row?.kind === "collapsed") { probs.expanded = true; return; }
    const refusal = part.mergeInstruction ? MERGE_TOKEN_NOTICE
      : probs.prefillRefusal ?? tokenSelectionRefusal(probs.record, probs.tokenIndex, row);
    if (refusal || !row) { state.toast = refusal; return; }
    if (blockFactConsistencyCheck(state) || generationBusy(state) || state.connection.down) return;
    await context.backend.run("continuing from a token", async (task) => {
      const target = await tokenRetakeTarget(part, probs.tokenIndex, row);
      if (state.probs !== probs || !task.storyCurrent()) return;
      closeTokenProbabilities(state);
      await generate(state, source, context.cache, context.repaint, part.instruction, part, null, task, context.backend,
        { target, viewer: probs });
    });
    return;
  }
  if (resolved.action === "next-part") await moveToNextPart(state, source, context);
}

function moveToken(probs: TokenProbabilitiesViewerState, delta: -1 | 1): void {
  const total = probs.record?.steps.length ?? 0;
  if (total === 0) return;
  const next = Math.max(0, Math.min(total - 1, probs.tokenIndex + delta));
  if (next === probs.tokenIndex) return;
  probs.tokenIndex = next;
  // Each token starts its own, freshly-collapsed alternatives list.
  probs.altIndex = 0;
  probs.expanded = false;
}

function moveAlternative(probs: TokenProbabilitiesViewerState, delta: -1 | 1): void {
  if (!probs.record) return;
  const rows = tokenRows(probs.record, probs.tokenIndex, probs.expanded);
  if (rows.length === 0) return;
  const current = rows[probs.altIndex];
  if (delta > 0 && !probs.expanded && current?.kind === "collapsed") {
    // The synthetic row is replaced in place by the alternatives it stood
    // for, so the cursor already sits on the first of them — no extra move.
    probs.expanded = true;
    return;
  }
  probs.altIndex = Math.max(0, Math.min(rows.length - 1, probs.altIndex + delta));
}

async function moveToNextPart(
  state: RuntimeState,
  source: AppSource,
  context: ActionContext
): Promise<void> {
  const probs = state.probs;
  if (probs === null) return;
  const view = createStoryViewModel(state.payload, state.stream);
  const index = view.parts.findIndex((part) => part.id === probs.nodeId);
  const next = index === -1 ? undefined : view.parts[index + 1];
  if (next === undefined) return;
  await showTake(state, source, context, next);
}

/** Open the viewer on `part`: reset to its first token, request the record
 *  when the stub says one exists, and repaint before the fetch settles so a
 *  slow load still shows the loading state right away. Shared by
 *  `openTokenProbabilities` (mode "NAV" → "PROBS") and `moveToNextPart`
 *  (already "PROBS"), which differ only in whether `state.mode` needs to
 *  change at all. */
async function showTake(
  state: RuntimeState,
  source: AppSource,
  context: ActionContext,
  part: StoryPart
): Promise<void> {
  state.mode = "PROBS";
  state.probs = initialProbsState(part.id);
  context.repaint();
  await loadTokenProbabilities(state, source, context, part.id, part.stub.tokenProbabilities === true);
}

function initialProbsState(nodeId: string): TokenProbabilitiesViewerState {
  return {
    nodeId,
    prefillRefusal: null,
    tokenIndex: 0,
    altIndex: 0,
    expanded: false,
    record: null,
    loading: true,
    empty: null
  };
}

async function loadTokenProbabilities(
  state: RuntimeState,
  source: AppSource,
  context: ActionContext,
  nodeId: string,
  hasRecord: boolean
): Promise<void> {
  const ran = await context.backend.run("loading token probabilities", async (task) => {
    const settings = source.demo ? source.settingsView : await source.api.getSettings().catch(() => null);
    let record: TokenProbabilityRecord | null = null;
    try {
      if (hasRecord) record = visibleTokenRecord(await source.api.getTokenProbabilities(task.storyId, nodeId));
    } catch {
      // The stub said the take had one; a 404 here is a race (pruned, or the
      // object failed to write) rather than a capability question. Either
      // way a broken diagnostic must never block the writer, so this falls
      // back to the same honest empty state a take that never asked would
      // show, instead of failing the whole viewer.
      record = null;
    }
    if (state.probs === null || state.probs.nodeId !== nodeId) return;
    const part = state.payload.path.find((node) => node.id === nodeId);
    state.probs.prefillRefusal = part?.mergeInstruction ? MERGE_TOKEN_NOTICE
      : settings ? tokenRouteRefusal(settings) : "Cannot check the prose model.";
    if (record && (!part || !tokenRecordMatches(record, part.text))) {
      state.probs.empty = { text: STALE_TOKEN_RECORD };
      state.probs.loading = false;
      return;
    }
    state.probs.record = record;
    state.probs.empty = record === null ? resolveTokenProbabilityEmptyReason(settings ?? source.settingsView) : null;
    state.probs.loading = false;
  });
  if (!ran && state.probs !== null && state.probs.nodeId === nodeId) {
    // Another backend task already owns the runtime — its own busy toast
    // already says why, so this just stops the viewer from spinning forever.
    state.probs.loading = false;
    state.probs.empty = { text: "Busy. Try again once the current task finishes." };
  }
}
