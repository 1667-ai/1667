import type { TakeMerge } from "../../shared/take-merge.js";
import { refreshRejectedContext } from "./runtime-settings.js";
import { createStoryIndex, pathLength } from "../../shared/story-model.js";
import type { CreateNodeRequest, StoryNode, StoryPayload } from "../../shared/types.js";
import type { TokenRetakeTarget } from "../../client/api.js";
import { tokenRecordMatches } from "../../shared/token-continuation.js";
import { generationOutcomeUncertain, transportDeadlineExpired } from "../../client/api-error.js";
import { continuationIntent, INACTIVE_TAKE_NOTICE, savedContinuation, type ContinueResult } from "../../shared/continuation-intent.js";
import {
  stoppedGenerationSaveBody,
  stoppedTextDisposition,
  type GenerationTarget
} from "../../shared/stopped-generation.js";
import { requestFactSuggestions } from "./fact-suggestions.js";
import type { ActionRunner, ActionTask } from "./action-runtime.js";
import { blockUncertainRootCreation } from "./first-take-guard.js";
import { ApiFailureError } from "./api-error.js";
import { textHash } from "./api.js";
import type { AppSource } from "./app.js";
import { setComposerText, type ComposerState } from "./composer-model.js";
import {
  createRestoredRetakeComposer,
  focusVisibleRetakeTarget,
  revealRetakeComposer,
  resumeDirectComposer
} from "./composer-ownership.js";
import { draftImageReferences, draftImagesFor, setDraftImages } from "./draft-image.js";
import { factDropNotice } from "./facts-model.js";
import { imageAttachmentFailureAction, IMAGE_REATTACH_NOTICE } from "./image-attachment-failure.js";
import { isPlainNavigation } from "./keys.js";
import { createStoryViewModel, lastPartRowIndex, rowIndexForNode, rowPart } from "./model.js";
import { recordNotice } from "./notice-log.js";
import type { PendingGenerationDraft, RuntimeState, StoryScreenState, StreamView } from "./state.js";
import {
  adoptSameStoryPayload,
  captureStoryFocus,
  reconcileMapNavigation,
  reconcileStoryActions,
  restoreStoryFocus
} from "./story-adoption.js";
import type { ProseStyle, WrapCache } from "./wrap.js";
import { followStoryViewport } from "./viewport-intent.js";
import { rememberFocus } from "./reading-position-persist.js";
import {
  attachReasoningPresentation,
  attachStreamPresentation,
  appendStreamReasoning,
  appendStreamText,
  drainStreamPresentation,
  disposeStreamPresentation,
  emptyStreamText,
  recoverStreamPresentation,
  resumeStreamPresentation,
  suspendStreamPresentation,
  streamHasSubstantiveText,
  streamTrimmedText
} from "./stream-text.js";

/** Generation owns the line from the pre-stream claim through adoption. */
export function generationBusy(state: Pick<StoryScreenState, "stream" | "abort">): boolean {
  return state.stream !== null || state.abort?.kind === "generation";
}

/** Narrower than generationBusy: only while the model is still streaming.
 * Stop clears the stream but holds the abort fence until the task settles,
 * and the writer must be able to reach the draft Stop just restored, so a
 * composer claim gates on this and not on generationBusy. */
export function streamLive(state: Pick<StoryScreenState, "stream">): boolean {
  return state.stream !== null;
}

/** The refusals that describe a running generation and nothing else. `app.ts`
 *  retires a toast on the next keystroke and nothing else does, so one of
 *  these outliving its own generation sits on screen stating something untrue
 *  until the writer happens to press a key. A settlement's own word, a
 *  failure or a saved take, is deliberately not in this set and always
 *  survives. */
const GENERATION_BUSY_TOASTS: ReadonlySet<string> = new Set([
  "stream running · esc stops it first",
  "stream running · esc stops it first · draft kept",
  // Refused because the target row was still virtual. Settlement is exactly
  // the moment that stops being true (story-actions.ts's persisted-target
  // guard), so this one goes stale the same way.
  "generation still landing · wait before changing this part"
]);

/** Retire a busy refusal whose generation has now settled. Call this wherever
 *  the abort fence drops, so the message goes when its condition goes. */
export function retireGenerationBusyToast(state: Pick<RuntimeState, "toast">): void {
  if (state.toast !== null && GENERATION_BUSY_TOASTS.has(state.toast)) state.toast = null;
}

/** Escape hides the transient stream now; its task keeps the abort fence. */
export function requestGenerationStop(state: RuntimeState, repaint: () => void): void {
  const active = state.abort?.kind === "generation" ? state.abort : null;
  if (active === null && state.stream === null) return;
  const stream = state.stream;
  const focus = captureStoryFocus(state);
  // The transport can deliver buffered prose during cancellation. Restore
  // a token selection only after settlement confirms that nothing landed.
  const restoredDraft = stream !== null
    && stream.tokenViewer === undefined
    && !streamHasSubstantiveText(stream)
    && restoreStoppedGenerationDraft(state, stream, true);
  if (active !== null) {
    active.stopInteractionVersion = state.interactionVersion;
    active.controller.abort();
  }
  state.stream = null;
  if (stream !== null) suspendStreamPresentation(stream);
  restoreStoryFocus(state, focus);
  if (restoredDraft && state.mode === "COMPOSE" && state.retakePrompt !== null) {
    focusVisibleRetakeTarget(state, state.retakePrompt);
  }
  reconcileStoryActions(state);
  reconcileMapNavigation(state);
  state.toast = null;
  repaint();
}

/** Matches exactly the failures whose envelope carries a clean-timeout
 *  provenance stamp (issue #345): the worker request deadline, the provider
 *  idle/total/header/first-token deadlines, and the HTTP operation lease
 *  deadline. Delegates to the shared `stoppedTextDisposition`
 *  (`shared/stopped-generation.ts`, #409 step 5 review item 5) — the one
 *  place the TUI and the web UI now agree on this allowlist — asking only
 *  "is this `"save"`?": a plain (non-`ApiFailureError`) error, which the web
 *  treats as `"keep-unsaved"` (its "Not saved" card — decision 3, connection
 *  loss carries no server verdict but a save right now would fail too), is
 *  *not* `"save"`, so this still returns `false` for it, exactly as it
 *  always has. The TUI has no such distinct state and takes the plain
 *  restore-and-toast path for both a plain error and a genuine rejection —
 *  this function's only real distinction is "save" vs. everything else.
 *
 *  Only the code that owns a deadline stamps the field, and only when the
 *  deadline itself is the whole failure. A timeout that masks a different
 *  rejection — an exact-echo rejection racing a worker deadline
 *  (server/worker-request-cancellation.ts builds that as a
 *  `DiagnosticServiceError` without the stamp), or a provider timeout after
 *  the echo contract already failed (server/generation-http.ts rethrows the
 *  rejection) — arrives without provenance and takes the plain
 *  restore-and-toast path, because committing that prose would durably save
 *  output the server refused. A new failure type defaults to *not* matching
 *  here. */
export function isTimeoutClassApiFailure(error: unknown): boolean {
  return stoppedTextDisposition(error) === "save";
}

export async function generate(...args: Parameters<typeof generateTake>): Promise<void> {
  await generateTake(...args);
}

export async function generateTake(
  state: RuntimeState,
  source: AppSource,
  cache: WrapCache<ProseStyle>,
  repaint: () => void,
  instruction: string,
  regenerateNode: Pick<StoryNode, "id" | "parentId"> | null,
  pendingDraft: PendingGenerationDraft | null,
  task: ActionTask,
  backend?: ActionRunner,
  retake?: { target: TokenRetakeTarget; viewer: NonNullable<RuntimeState["probs"]> }
    | { target: { merge: TakeMerge }; reviewedVersion: StoryPayload["aggregateVersion"]; viewer?: never }
    | { target: { advisorDirections: readonly string[] }; reviewedVersion: StoryPayload["aggregateVersion"]; viewer?: never }
): Promise<ContinueResult> {
  if (regenerateNode === null && blockUncertainRootCreation(state)) {
    restorePendingGenerationDraft(state, pendingDraft);
    return { kind: "failed" };
  }
  if (state.abort !== null) return { kind: "failed" };
  const controller = new AbortController();
  const active = {
    kind: "generation" as const,
    controller,
    stopInteractionVersion: null as number | null
  };
  state.abort = active;
  // Publish the provider claim before textHash() yields. ActionRuntime's
  // start repaint happens before this claim exists, and prompt-token work
  // already in flight must stop for the complete provider-work lifetime.
  repaint();
  const signal = controller.signal;
  const storyId = task.storyId;
  const composerClaimEpoch = state.composerClaimEpoch;
  const owns = task.owns;
  const storyCurrent = task.storyCurrent;
  const interactionCurrent = task.interactionCurrent;
  const settlementMayOwnFocus = () => interactionCurrent()
    || (active.stopInteractionVersion !== null
      && state.interactionVersion === active.stopInteractionVersion);
  const focusPart = rowPart(createStoryViewModel(state.payload), state.focusIndex);
  const intent = continuationIntent(
    state.payload,
    focusPart?.id ?? null,
    instruction,
    regenerateNode,
    state.activeWriting.defaultContinueDirection
  );
  const leaf = intent.leaf;
  const fromSeam = intent.fromSeam;
  // A chapter boundary turns an empty Continue into a new child. Mirror that
  // effective server shape while streaming so the text appears below the
  // divider instead of temporarily extending the closed chapter.
  const append = intent.appendLast;
  const targetId = append ? leaf!.id : `stream-${crypto.randomUUID()}`;
  const genId = crypto.randomUUID();
  let appendBaseHash: string | undefined;
  try {
    appendBaseHash = append ? await textHash(leaf!.text) : undefined;
  } catch (error) {
    if (state.abort === active) {
      state.abort = null;
      retireGenerationBusyToast(state);
    }
    if (signal.aborted) {
      restorePendingGenerationDraft(
        state,
        pendingDraft,
        settlementMayOwnFocus()
      );
    } else if (owns() && storyCurrent()) {
      restorePendingGenerationDraft(
        state,
        pendingDraft,
        settlementMayOwnFocus()
      );
      state.toast = error instanceof Error ? error.message : String(error);
    }
    repaint();
    return { kind: signal.aborted ? "stopped" : "failed" };
  }
  if (signal.aborted || !owns() || !storyCurrent()) {
    if (state.abort === active) {
      state.abort = null;
      retireGenerationBusyToast(state);
    }
    if (signal.aborted) {
      restorePendingGenerationDraft(
        state,
        pendingDraft,
        settlementMayOwnFocus()
      );
    }
    repaint();
    return { kind: "stopped" };
  }
  const parentId = intent.parentId;
  const virtualNumber = regenerateNode !== null
    ? pathLength(createStoryIndex(state.payload), regenerateNode.id)
    : fromSeam ? intent.focusPathIndex + 2 : undefined;
  const stream: StreamView = {
    targetId,
    parentId,
    append,
    ...(retake?.viewer ? { tokenViewer: retake.viewer } : retake?.target),
    startedAt: new Date().toISOString(),
    composerClaimEpoch,
    instruction: append ? instruction : intent.instruction,
    ...emptyStreamText(),
    genId,
    ...(pendingDraft === null ? {} : { pendingDraft }),
    ...(appendBaseHash === undefined ? {} : { appendBaseHash }),
    ...(virtualNumber === undefined ? {} : { partNumber: virtualNumber }),
    ...(regenerateNode === null ? {} : { retakeNodeId: regenerateNode.id })
  };
  attachStreamPresentation(stream, () => {
    if (state.stream === stream && state.payload.id === storyId) repaint();
  });
  const preStreamFocus = captureStoryFocus(state);
  state.stream = stream;
  const previousFocus = state.focusIndex;
  let adopted = false;
  let uncertain = false;
  let confirmed = false;
  let preserveStoppedStream = false;
  const streamingView = createStoryViewModel(state.payload, stream);
  const targetRow = rowIndexForNode(streamingView, targetId);
  if (interactionCurrent()) {
    state.focusIndex = targetRow < 0 ? lastPartRowIndex(streamingView) : targetRow;
    followStoryViewport(state);
  } else restoreStoryFocus(state, preStreamFocus);
  repaint();
  // Set only for a genuine failure (not the writer's Escape) that leaves
  // substantive prose behind.
  let failedWithText: string | null = null;
  let failure: unknown;
  try {
    const apiTarget = append
      ? { appendTo: leaf!.id, expectedTextHash: appendBaseHash! }
      : { parentId, ...retake?.target };
    // The ordered Draft Images this submission captured. They come from the
    // pending draft rather than from the live composer, because the composer
    // is cleared the moment the request goes out and a retry after a failure
    // must send exactly what the first attempt sent. A Retake's inherited
    // attachments are absent here on purpose: the server derives those from
    // the current manifest, so the client never names a committed object.
    const draftImages = pendingDraft?.images ?? [];
    const imageReferences = draftImageReferences(draftImages);
    const result = await source.api.continueStory(
      storyId,
      instruction,
      genId,
      apiTarget,
      (delta) => {
        if (!owns()
          || !storyCurrent()
          || (state.stream !== stream && !signal.aborted)) return;
        appendStreamText(stream, delta);
        // Content identity makes exact reads miss while the completed prior
        // entry remains available for resumable append-prefix reuse. The
        // presentation controller repaints only when its visible prefix
        // changes.
      },
      signal,
      {
        // Text that arrived after Stop: the transport withholds it from
        // onDelta and hands the whole tail here at terminal settlement, so
        // the stopped-generation commit below still saves every byte the
        // server delivered.
        onStopped: (tail) => {
          if (!owns() || !storyCurrent()) return;
          appendStreamText(stream, tail);
        },
        // Same ownership guard as onDelta, on the reasoning channel. Durable
        // storage stays server-owned; this callback only updates the live
        // stream view. It appends and repaints like prose without taking part
        // in prose commit bookkeeping.
        onReasoning: (delta) => {
          if (!owns()
            || !storyCurrent()
            || (state.stream !== stream && !signal.aborted)) return;
          const visible = state.stream === stream;
          const presentation = attachReasoningPresentation(stream, () => {
            if (state.stream === stream && state.payload.id === storyId) repaint();
          });
          if (!visible) presentation.suspend();
          appendStreamReasoning(stream, delta.text, delta.tokenCount);
          if (delta.text.length === 0 && visible) repaint();
        },
        // Same withheld-tail contract as onStopped, on the reasoning channel.
        onReasoningStopped: (tail) => {
          if (!owns() || !storyCurrent()) return;
          const visible = state.stream === stream;
          const presentation = attachReasoningPresentation(stream, () => {
            if (state.stream === stream && state.payload.id === storyId) repaint();
          });
          if (!visible) presentation.suspend();
          appendStreamReasoning(stream, tail, stream.reasoning?.tokenCount ?? 0);
        }
      },
      imageReferences,
      retake && "reviewedVersion" in retake ? retake.reviewedVersion : undefined
    );
    if (result !== null && storyCurrent()) {
      await drainStreamPresentation(stream);
      if (!storyCurrent()) return { kind: "stopped" };
      if (state.stream === stream) state.stream = null;
      const updated = result.payload;
      adoptSameStoryPayload(state, updated, cache);
      const leaf = updated.path.at(-1);
      if (leaf?.genId === genId) {
        state.freshLandedAt = new Map(state.freshLandedAt).set(leaf.id, Date.now());
        focusLandedGeneration(state, source, updated, settlementMayOwnFocus());
      } else if (settlementMayOwnFocus()) {
        state.toast = INACTIVE_TAKE_NOTICE;
      } else {
        recordNotice(state.notices, "toast", INACTIVE_TAKE_NOTICE);
      }
      adopted = true;
      confirmed = true;
      clearPendingGenerationDraft(state, pendingDraft, stream);
      if (backend && !signal.aborted) {
        const take = updated.path.find((part) => part.genId === genId);
        requestFactSuggestions(state, source, updated, take, backend, repaint);
      }
      // Admission's real, post-shedding drop set — not the pre-flight guess
      // the context meter shows before the request is sent (see issue #281
      // review finding C). A toast is the one honest way to say what this
      // specific request actually dropped, after the fact.
      const notice = factDropNotice(result.droppedFacts);
      if (notice !== null) state.toast = state.toast === INACTIVE_TAKE_NOTICE ? `${INACTIVE_TAKE_NOTICE} · ${notice}` : notice;
    }
  } catch (error) {
    if (!signal.aborted) failure = error;
    if (signal.aborted && stream.merge) uncertain = generationOutcomeUncertain(error);
    if (!signal.aborted && storyCurrent()) {
      const message = error instanceof Error ? error.message : String(error);
      // A rejection this late that isTimeoutClassApiFailure positively
      // identifies as a clean timeout — never the writer's Escape — still
      // leaves prose in `stream.text` that is exactly as real as a Stop's,
      // and just as worth keeping (issues #326/#345). Everything else,
      // including a provider outright rejecting the continuation, takes the
      // plain restore-and-toast path below — see isTimeoutClassApiFailure's
      // own comment for why this is an allowlist, not a denylist.
      if (streamHasSubstantiveText(stream) && isTimeoutClassApiFailure(error)) {
        failedWithText = message;
      } else {
        uncertain = generationOutcomeUncertain(error);
        restorePendingGenerationDraft(
          state,
          pendingDraft,
          settlementMayOwnFocus()
        );
        state.toast = withdrawExpiredDraftImages(pendingDraft, error) ?? message;
      }
    }
  } finally {
    if ((signal.aborted || failedWithText !== null)
      && owns()
      && storyCurrent()
      && !adopted) {
      const settlement = await settleStoppedGeneration(
        state,
        source,
        stream,
        pendingDraft,
        storyId,
        storyCurrent,
        settlementMayOwnFocus,
        cache
      );
      adopted = settlement.adopted;
      confirmed = settlement.committed;
      preserveStoppedStream = settlement.preserveStream;
      // This block must never overwrite settle's own toast — it is the one
      // actionable message the writer needs.
      if (failedWithText !== null && storyCurrent()) {
        const notice = settlement.committed
          ? state.payload.path.at(-1)?.genId === genId
            ? `${failedWithText} · generation stopped · text kept`
            : `${failedWithText} · ${INACTIVE_TAKE_NOTICE}`
          : failedWithText;
        // recordNotices only sweeps state.toast into the C-37 log when the
        // channel's value changes (notice-log.ts), so a toast this settlement
        // never owns focus to show is never recorded anywhere either. A
        // 30-minute deadline is likeliest to fire exactly when the writer has
        // walked away or moved on — precisely when settlement no longer owns
        // focus. Set the toast or record the notice directly, never both: a
        // shown toast is already swept into the log by the app's own repaint
        // (recordSessionNotices, app.ts), so recording it here too would be a
        // second, duplicate entry for the one fact this branch has to say.
        if (settlement.committed && settlementMayOwnFocus()) state.toast = notice;
        else recordNotice(state.notices, "toast", notice);
      }
    } else if (!adopted) {
      restorePendingGenerationDraft(
        state,
        pendingDraft,
        settlementMayOwnFocus()
      );
    }
    if (state.abort === active) {
      state.abort = null;
      retireGenerationBusyToast(state);
    }
    if (state.stream === stream && !preserveStoppedStream) {
      const focus = captureStoryFocus(state);
      state.stream = null;
      restoreStoryFocus(state, focus);
      reconcileStoryActions(state);
      reconcileMapNavigation(state);
    }
    if (state.stream !== stream) disposeStreamPresentation(stream);
    if (!adopted && interactionCurrent()) {
      state.focusIndex = Math.min(previousFocus, Math.max(0, createStoryViewModel(state.payload).rows.length - 1));
    }
    repaint();
  }
  if (failure) {
    await refreshRejectedContext(state, source, failure);
    repaint();
  }
  if (!storyCurrent()) return { kind: "stopped" };
  if (signal.aborted && stream.merge) {
    if (confirmed || state.payload.path.some((part) => part.genId === genId)) {
      return savedContinuation(state.payload, genId, true);
    }
    if (uncertain || preserveStoppedStream) return { kind: "uncertain", genId };
  }
  if (signal.aborted) return { kind: "stopped" };
  if (retake && "advisorDirections" in retake.target && transportDeadlineExpired(failure)) return { kind: "uncertain", genId };
  if (preserveStoppedStream && failedWithText !== null) return { kind: "uncertain", genId, partial: true };
  if (uncertain || preserveStoppedStream) return { kind: "uncertain", genId };
  return adopted ? savedContinuation(state.payload, genId, failedWithText !== null) : { kind: "failed" };
}

/** Restore the exact submitted direction and optionally return focus to it. */
export function restorePendingGenerationDraft(
  state: RuntimeState,
  draft: PendingGenerationDraft | null,
  revealIfUnclaimed = true
): boolean {
  if (draft === null || state.pendingGenerationDraft !== draft) return false;
  if (draft.kind === "retake") {
    const retakePrompt = draft.retakePrompt;
    if (state.retakePrompt !== null && state.retakePrompt !== retakePrompt) {
      state.pendingGenerationDraft = null;
      return false;
    }
    if (state.retakePrompt === null) {
      // A visible Direct composer is a newer owner. A transient surface keeps
      // the failed retake dormant until the writer explicitly resumes it.
      if (state.mode === "COMPOSE") {
        state.pendingGenerationDraft = null;
        return false;
      }
      draft.restored = true;
      restoreDraftImages(retakePrompt.composer, draft.images);
      if (!revealIfUnclaimed || !isPlainNavigation(state)) return true;
    }
    draft.restored = true;
    restoreDraftImages(retakePrompt.composer, draft.images);
    if (revealIfUnclaimed && isPlainNavigation(state)) revealRetakeComposer(state, retakePrompt);
    return true;
  }
  if (state.composer !== draft.composer
    || state.composerClaimEpoch !== draft.composerClaimEpoch
    || state.retakePrompt !== null) {
    state.pendingGenerationDraft = null;
    return false;
  }
  if (state.composer.text.length > 0 && state.composer.text !== draft.text) {
    state.pendingGenerationDraft = null;
    return false;
  }
  if (draft.restored && state.composer.text.length === 0) {
    state.pendingGenerationDraft = null;
    return false;
  }
  draft.restored = true;
  if (state.composer.text.length === 0) {
    setComposerText(state.composer, draft.text);
    state.composer.cursor = draft.cursor;
    state.composer.fullscreen = draft.fullscreen;
    state.composerScrollTop = draft.composerScrollTop;
    restoreDraftImages(state.composer, draft.images);
    // Mode restoration is focus transfer, not merely data recovery. Claim it
    // only as the direct result of this request while the original NAV screen
    // is otherwise untouched; late input and transient surfaces keep focus.
    if (revealIfUnclaimed && isPlainNavigation(state)) state.mode = "COMPOSE";
  }
  return true;
}

/** A failed generation's Draft Images were never cleared from `composer` at
 *  send time — only a successful admission clears them
 *  (`clearPendingGenerationDraft`) — so this is a no-op on the common path.
 *  It stays explicit rather than relying on that as an implicit invariant,
 *  and it is the one place `draft.images` (absent for a caller outside this
 *  slice, e.g. a rewrite's own submission) is read back in. */
function restoreDraftImages(
  composer: ComposerState,
  images: PendingGenerationDraft["images"]
): void {
  if (images === undefined) return;
  setDraftImages(composer, images);
}

/** Strip Draft Images from a failed draft when the failure names an expired
 *  Draft Lease specifically (`imageAttachmentFailureAction`) — the staged
 *  bytes are gone, so nothing here can retry with them. Returns the notice
 *  to show in place of the plain failure message, or null when the failure
 *  was not about an expired lease, or the draft had no images to drop. */
function withdrawExpiredDraftImages(
  draft: PendingGenerationDraft | null,
  error: unknown
): string | null {
  if (draft === null) return null;
  const code = error instanceof ApiFailureError ? error.code : null;
  if (imageAttachmentFailureAction(code) !== "reattach") return null;
  const composer = draft.kind === "direct" ? draft.composer : draft.retakePrompt.composer;
  if (draftImagesFor(composer).length === 0) return null;
  setDraftImages(composer, []);
  return IMAGE_REATTACH_NOTICE;
}

/** Return an empty stopped request to the composer without taking ownership
 * from a newer direction the user wrote while that request was in flight. */
export function restoreStoppedGenerationDraft(
  state: RuntimeState,
  stream: StreamView | null,
  revealIfUnclaimed = true
): boolean {
  // An abort in generate's pre-stream await has no StreamView yet; generate's
  // finally block still holds and restores that request's exact draft object.
  if (stream === null || stream.merge) return false;
  if (stream.tokenViewer) {
    if (!revealIfUnclaimed || !isPlainNavigation(state) || stream.composerClaimEpoch !== state.composerClaimEpoch) {
      return false;
    }
    const { nodeId, record } = stream.tokenViewer;
    const part = state.payload.path.find((node) => node.id === nodeId);
    if (!part || !record || !tokenRecordMatches(record, part.text)) return false;
    state.probs = stream.tokenViewer;
    state.mode = "PROBS";
    return true;
  }
  if (stream.pendingDraft !== undefined) {
    return restorePendingGenerationDraft(state, stream.pendingDraft, revealIfUnclaimed);
  }
  const olderDraft = state.pendingGenerationDraft;
  if (olderDraft?.kind === "direct" && state.composer.text !== olderDraft.text) {
    state.pendingGenerationDraft = null;
  }
  if (state.retakePrompt === null
    && state.pendingGenerationDraft === null
    && stream.composerClaimEpoch === state.composerClaimEpoch
    && state.composer.text.length === 0
    && (stream.instruction.trim().length > 0 || stream.retakeNodeId !== undefined)) {
    if (stream.retakeNodeId === undefined) {
      setComposerText(state.composer, stream.instruction);
      if (revealIfUnclaimed && isPlainNavigation(state)) state.mode = "COMPOSE";
    } else {
      const restoredRetake = createRestoredRetakeComposer(
        state, stream.retakeNodeId, stream.instruction, { kind: "retake" }
      );
      stream.restoredRetakePrompt = restoredRetake;
      if (revealIfUnclaimed && isPlainNavigation(state)) {
        revealRetakeComposer(state, restoredRetake);
      }
    }
    return true;
  }
  return false;
}

async function settleStoppedGeneration(
  state: RuntimeState,
  source: AppSource,
  stream: StreamView,
  pendingDraft: PendingGenerationDraft | null,
  storyId: string,
  storyCurrent: () => boolean,
  settlementMayOwnFocus: () => boolean,
  cache: WrapCache<ProseStyle>
): Promise<{
  readonly adopted: boolean;
  readonly preserveStream: boolean;
  /** True only when this call's own createNode actually committed the
   *  streamed text. `adopted` is not a substitute for this: the catch
   *  branch below can also report `adopted: true` when its loadStory
   *  fallback succeeds after a failed commit, and in that case nothing
   *  was durably saved — the caller's "text kept" toast/notice must gate
   *  on this flag, never on `adopted`. */
  readonly committed: boolean;
}> {
  const substantive = streamHasSubstantiveText(stream);
  const text = stream.append || stream.tokenViewer ? stream.text : streamTrimmedText(stream);
  // A story-mutation gate rejects every other mutating call while a
  // recovery warning is outstanding (tui/src/worker-transport.ts's
  // `beginCall`) — including this one, if a deadline (or any other stopped
  // generation) happens to land while an unrelated warning is still
  // unresolved. This commit is exactly the kind of mutation
  // RecoveryWarningFeed.runRecoveryMutation exists to admit: it resolves
  // this generation by landing its own already-streamed text under its own
  // genId, the same idempotent, hash-guarded commit any other stopped
  // generation uses. Without this, the commit fails, the stream stays
  // preserved for display, and recovery's own reconciliation refuses to run
  // while a stream is visible (recovery-orchestration.ts's
  // `refreshAfterRecovery`) — a deadlock, not a discard. `demoAppSource`
  // (used by this file's tests) has no `backendRecovery`, so the fallback
  // calls `source.api.createNode` directly, matching every other caller of
  // this pattern (see retireUnknownGenerations and loadReconciliationTarget
  // in recovery-orchestration.ts).
  const commitNode = (body: CreateNodeRequest) =>
    source.backendRecovery?.runRecoveryMutation(() => source.api.createNode(storyId, body))
      ?? source.api.createNode(storyId, body);
  const commitNodeAfterReload = async (body: CreateNodeRequest): Promise<StoryPayload> => {
    try {
      return await commitNode(body);
    } catch (error) {
      if (!(error instanceof ApiFailureError)
        || error.code !== "revision_conflict"
        || !storyCurrent()) throw error;
      const current = await source.api.loadStory(storyId);
      if (!storyCurrent()) throw error;
      // A Stop may leave the stream visible. Detach it for this adoption so
      // the stale streamed projection is not applied on top of the refreshed
      // payload, then restore it for the retry/failure guards below.
      const visibleStream = state.stream === stream;
      if (visibleStream) state.stream = null;
      adoptSameStoryPayload(state, current, cache);
      if (visibleStream && state.stream === null) state.stream = stream;
      return await commitNode(body);
    }
  };
  try {
    let payload: StoryPayload;
    if (!substantive) {
      payload = await source.api.loadStory(storyId);
    } else {
      const genId = stream.genId;
      if (genId === undefined) throw new Error("Stopped generation lost its identity");
      let target: GenerationTarget;
      if (stream.append) {
        const expectedTextHash = stream.appendBaseHash;
        if (expectedTextHash === undefined) throw new Error("Stopped append lost its source hash");
        target = { mode: "append", appendTo: stream.targetId, expectedTextHash };
      } else {
        target = {
          mode: "take", parentId: stream.parentId, prefilled: stream.tokenViewer !== undefined,
          mergeInstruction: stream.merge !== undefined
        };
      }
      // Shared with the web's own `settle.ts` (#409 step 5 review item 7) —
      // both surfaces build the exact same `createNode` body from a stopped
      // generation's buffered text. `substantive` (checked above) already
      // guarantees this is never `null` here.
      const body = stoppedGenerationSaveBody(target, genId, stream.instruction, text);
      if (body === null) throw new Error("1667: stoppedGenerationSaveBody disagreed with streamHasSubstantiveText");
      payload = await commitNodeAfterReload(body);
    }
    // Keep the visible prefix aligned with the durable payload. `stream.text`
    // remains the authoritative value used by this recovery commit.
    resumeStreamPresentation(stream);
    await drainStreamPresentation(stream);
    if (!storyCurrent()) {
      return { adopted: false, preserveStream: false, committed: substantive };
    }
    if (state.stream === stream) state.stream = null;
    adoptSameStoryPayload(state, payload, cache);
    if (!substantive) {
      restoreStoppedGenerationDraft(
        state,
        stream,
        settlementMayOwnFocus()
      );
    }
    if (substantive) clearPendingGenerationDraft(state, pendingDraft, stream);
    if (substantive) {
      if (payload.path.at(-1)?.genId === stream.genId) {
        focusLandedGeneration(state, source, payload, settlementMayOwnFocus());
      } else if (settlementMayOwnFocus()) {
        state.toast = INACTIVE_TAKE_NOTICE;
      }
    }
    return { adopted: true, preserveStream: false, committed: substantive };
  } catch (error) {
    if (!storyCurrent()) {
      return { adopted: false, preserveStream: false, committed: false };
    }
    const payload = await source.api.loadStory(storyId).catch(() => null);
    const adopted = payload !== null && storyCurrent();
    if (adopted) adoptSameStoryPayload(state, payload, cache);
    if (substantive) {
      state.stream = stream;
      // A preserved recovery stream must expose every undurable byte without
      // one unbounded repaint on the failure path.
      recoverStreamPresentation(stream);
    }
    restorePendingGenerationDraft(
      state,
      pendingDraft,
      settlementMayOwnFocus()
    );
    const reason = error instanceof Error ? error.message : String(error);
    const message = stream.merge && substantive && !reason.includes("Copy the text")
      ? reason + " Copy the text before you discard it." : reason;
    // Set the toast or record the notice directly, never both: a shown
    // toast is already swept into the C-37 log by the app's own repaint
    // (recordSessionNotices, app.ts), so recording it here too would be a
    // second, duplicate entry for the one fact this branch has to say. The
    // writer still needs to learn a stopped generation's recovery save also
    // failed even when nothing shows it, since its prose is still sitting,
    // undurable, in state.stream — this does not change what a
    // user-initiated Stop displays, only what its failure leaves behind.
    if (settlementMayOwnFocus() && storyCurrent()) {
      state.toast = message;
    } else {
      recordNotice(state.notices, "toast", message);
    }
    return { adopted, preserveStream: substantive, committed: false };
  }
}

/** Focus a landed generation only while the request or its Stop action is
 * still the latest writer interaction. */
function focusLandedGeneration(
  state: RuntimeState,
  source: AppSource,
  payload: StoryPayload,
  mayOwnFocus: boolean
): void {
  if (!mayOwnFocus) return;
  state.focusIndex = lastPartRowIndex(createStoryViewModel(payload));
  rememberFocus(state, source);
}

/** Exported so the rewrite composer's send path (rewrite-action.ts) can
 *  finalize its own `retake`-kind draft on success, the same as `generate()`
 *  does here — the function only ever looks at the session object a draft
 *  wraps, never at what operation produced it. */
export function clearPendingGenerationDraft(
  state: RuntimeState,
  draft: PendingGenerationDraft | null,
  stream?: StreamView
): void {
  if (stream?.restoredRetakePrompt !== undefined) {
    const restoredPrompt = stream.restoredRetakePrompt;
    if (state.retakePrompt === restoredPrompt
      && restoredPrompt.composer.text === stream.instruction
      && state.historyDraft === null) {
      resumeDirectComposer(state, restoredPrompt, false);
    }
    delete stream.restoredRetakePrompt;
  }
  if (draft === null || state.pendingGenerationDraft !== draft) return;
  // Clear Draft Images only now that the mutation has admitted them — never
  // at send time, unlike the instruction text, which clears optimistically
  // and is restored on failure. Guarded by reference identity so a newer
  // attachment made while this request was in flight (composer reopened
  // mid-stream) is never clobbered by a stale success.
  const draftComposer = draft.kind === "direct" ? draft.composer : draft.retakePrompt.composer;
  if (draft.images !== undefined && draftImagesFor(draftComposer) === draft.images) {
    setDraftImages(draftComposer, []);
  }
  if (draft.kind === "direct") {
    const unchangedRestoredOwner = draft.restored
      && state.composer === draft.composer
      && state.composerClaimEpoch === draft.composerClaimEpoch
      && state.retakePrompt === null
      && state.composer.text === draft.text
      && state.historyDraft === null;
    if (unchangedRestoredOwner) {
      setComposerText(state.composer, "");
      state.composer.fullscreen = false;
      state.composerScrollTop = 0;
    }
    state.pendingGenerationDraft = null;
    return;
  }
  if (draft.kind === "retake" && state.retakePrompt === draft.retakePrompt) {
    const promptEditedAfterRestore = draft.restored
      && (draft.retakePrompt.composer.text !== draft.text || state.historyDraft !== null);
    if (!promptEditedAfterRestore) resumeDirectComposer(state, draft.retakePrompt, false);
  }
  state.pendingGenerationDraft = null;
}
