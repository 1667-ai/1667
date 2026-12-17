import type { Story } from "../shared/types.js";
import {
  GenerationResultError,
  ServiceError
} from "./errors.js";
import {
  classifyProviderAbort,
  providerAbortForError
} from "./provider-abort.js";
import type {
  MutationCoordinator,
  MutationCoordinatorRequest,
  StoryMutationTarget
} from "./mutation-coordinator.js";
import { hashStartedMutationRecord } from "./mutation-ledger-codec.js";
import {
  MutationLedgerStore,
  type StoryMutationReceipt
} from "./mutation-ledger-store.js";
import type {
  MutationResult,
  PreparedDomainError,
  PreparedUserMutationRecord,
  ProviderMutationMethod,
  StartedMutationRecord
} from "./mutation-ledger-types.js";
import {
  requireExpectedStoryVersion,
  storyAggregateVersion
} from "./story-aggregate-state.js";
import type { StoryAggregateSession } from "./story-aggregate-session.js";
import type { ActiveProviderStarts } from "./story-provider-active-starts.js";
import type {
  ProviderStoryAdmission,
  ProviderStoryMutationCommit,
  ProviderStoryRun,
  ProviderStoryReplay
} from "./story-provider-contract.js";
import { applyProviderStoryEffect } from "./story-provider-effect.js";
import {
  ScopedProviderStoryRuntime
} from "./story-mutation-runtime.js";
import type { PreparedProviderStoryEffect } from "./story-provider-preparation.js";
import {
  providerOutcomeUnknown,
  requireUnacknowledgedProviderReceipt,
  terminalProviderConflict
} from "./story-provider-receipt.js";
import { runTerminalStoryPhase } from "./story-provider-phase.js";
import {
  ProviderTerminalReplay,
  StoryProviderRaceResolver
} from "./story-provider-race.js";
import {
  commitPreparedStoryTransaction,
  corruptStoryReceipt,
  hashFormattedStoryEnvelope,
  requireFreshStoryMutation,
  storyIdFromScope,
  StoryMutationRecovery,
  storyResult,
  timestamp,
  type StoryMutationClock,
  type StoryMutationHooks
} from "./story-mutation-transaction.js";
import { reduceStoryV6 } from "./story-v6-reducer.js";
import { formatStoryEnvelope } from "./story-v6-codec.js";
import type { StoryStore } from "./stories.js";
import type { ProviderPointer } from "./story-v6-types.js";
import { storyRecoveryAdmission } from "./story-aside-recovery.js";
import type { AsideAnchor } from "../shared/aside-session.js";
import { isChapterSummary } from "../shared/story-tree.js";
import {
  isLegacyAsideVirtualSessionId,
  LEGACY_ASIDE_SESSION_ID,
  sameAsideAnchor
} from "./aside-session-store.js";

export class StoryProviderMutationStore {
  private readonly races: StoryProviderRaceResolver;

  constructor(
    private readonly stories: StoryStore,
    private readonly coordinator: MutationCoordinator,
    private readonly ledger: MutationLedgerStore,
    private readonly recovery: StoryMutationRecovery,
    private readonly activeStarts: ActiveProviderStarts,
    private readonly now: StoryMutationClock,
    private readonly hooks: StoryMutationHooks = {}
  ) {
    this.races = new StoryProviderRaceResolver(
      stories,
      coordinator,
      ledger,
      recovery,
      now,
      hooks
    );
  }

  /** Three short claims: admission, durable provider start, terminal
   * publication. Provider preparation and streaming run between them, so local
   * edits remain available while the model is working. */
  async run<Method extends ProviderMutationMethod, Value>(
    input: unknown,
    method: Method,
    operation: ProviderStoryRun<Method, Value>
  ): Promise<ProviderStoryMutationCommit<Value>> {
    const admitted = await this.coordinator.runStory(input, async (request) => {
      const storyId = storyIdFromScope(request.scope);
      const receipt = await this.ledger.loadStoryReceipt(
        request.scope,
        request.mutationId
      );
      requireFreshStoryMutation(receipt, request.mutationId, this.now);
      requireUnacknowledgedProviderReceipt(receipt, request, method);
      const recoveryAdmission = storyRecoveryAdmission(
        this.stories,
        method,
        request,
        receipt
      );
      if ((method === "askAside" || method === "retakeAside")
        && !recoveryAdmission.allowed) {
        throw new ServiceError(
          400,
          "Aside is not available in this release.",
          "aside_not_supported"
        );
      }

      const opened = await this.open(
        storyId,
        request,
        method,
        receipt,
        operation.replayValue,
        operation.recoverStarted,
        recoveryAdmission.allowed
      );
      return { request, storyId, opened };
    });
    if (admitted.opened.kind === "replayed") {
      return {
        ...admitted.opened.commit,
        value: admitted.opened.value
      };
    }

    if (admitted.opened.kind === "recovering") {
      const { request, storyId } = admitted;
      const { story, manifest, started, value, effect } = admitted.opened;
      const runtime = new ScopedProviderStoryRuntime<Method>(
        story,
        manifest,
        request.mutationId
      );
      await runtime.commitPreparedProviderEffect(storyId, effect);
      const committed = await runTerminalStoryPhase(
        this.coordinator,
        request,
        async () => await this.commitTerminal(
          storyId,
          request,
          method,
          started,
          runtime
        )
      );
      return { ...committed, value };
    }

    const { request, storyId } = admitted;
    const { story, manifest, releaseSnapshot } = admitted.opened;
    const asideDocumentIdAtAdmission = story.asideDocumentId;
    // Legacy V1 admission captures the exact object identity that the prompt
    // loaded. V2 sessions use their own document/anchor identity and must not
    // inherit this unrelated story-wide guard. Materializing the virtual V1
    // session keeps the V1 check.
    // Pinned once `startProvider` learns the active prompt's Image Object
    // ids, released here on every exit path: success, provider failure, or
    // an admission error thrown before the provider ever started. Pinning
    // this early, alongside the durable provider-started receipt rather
    // than only at commit, keeps a Draft Image's object readable through
    // the whole provider round trip even if its Draft Lease expires while
    // the model is still working (rollout plan: "Pin each admitted Image
    // Object in ProviderSnapshotPins until the provider request ends").
    let pinnedImageObjectIds: readonly string[] = [];
    try {
      try {
        const runtime = new ScopedProviderStoryRuntime<Method>(story, manifest, request.mutationId);
        let started: StartedMutationRecord | null = null;
        let startedPromise: Promise<StartedMutationRecord> | null = null;
        const startProvider = async (): Promise<void> => {
          // Read now, not when startedPromise's callback eventually runs:
          // this closure fires the instant the caller is ready to send
          // provider bytes, which is exactly when generation-http.ts has
          // already declared the active prompt's Image Object ids (if any).
          const imageObjectIds = runtime.imageObjectIds;
          if (imageObjectIds.length > 0 && pinnedImageObjectIds.length === 0) {
            this.stories.pinImages(storyId, imageObjectIds);
            pinnedImageObjectIds = imageObjectIds;
          }
          startedPromise ??= this.coordinator.runStoryPhase(
            request,
            async () => {
              const sessionResolution = runtime.asideSessionResolution;
              const needsLegacyAsideGuard = method === "askAside"
                || method === "retakeAside"
                  ? sessionResolution === null
                    || ((sessionResolution.sessionId === LEGACY_ASIDE_SESSION_ID
                      || isLegacyAsideVirtualSessionId(sessionResolution.sessionId))
                      && sessionResolution.documentId === null
                      && asideDocumentIdAtAdmission !== undefined
                      && asideDocumentIdAtAdmission !== null)
                  : false;
              return await this.publishStarted(
                storyId,
                request,
                method,
                imageObjectIds,
                needsLegacyAsideGuard
                  ? { expectedAsideDocumentId: asideDocumentIdAtAdmission }
                  : undefined,
                sessionResolution
              );
            }
          );
          started = await startedPromise;
        };
        const failProvider = async (error: unknown): Promise<never> => {
          await this.races.recordFailure(
            storyId,
            request,
            method,
            started,
            error,
            async (record, code) => await this.commitTerminalError(
              storyId,
              request,
              method,
              record,
              code
            )
          );
          throw error;
        };

        let value: Value;
        try {
          value = await operation.work({
            stories: runtime,
            providerStarted: startProvider,
            signal: operation.signal
          });
        } catch (error) {
          const abort = providerAbortForError(operation.signal, error);
          return await failProvider(
            abort.kind === "none" ? error : abort.error
          );
        }
        if (started === null && runtime.effect !== null) await startProvider();
        if (started === null) {
          return await this.coordinator.runStoryPhase(request, async () =>
            await this.stories.withAggregateSession(storyId, async (session) => ({
              story: await session.loadLive(),
              result: storyResult(session.snapshot.manifest),
              aggregateVersion: storyAggregateVersion(session.snapshot),
              value
            }))
          );
        }
        if (runtime.effect === null) {
          const cancellation = providerAbortFailure(operation);
          if (cancellation !== null) {
            return await failProvider(cancellation);
          }
          throw providerOutcomeUnknown(request.mutationId);
        }

        try {
          const committed = await runTerminalStoryPhase(
            this.coordinator,
            request,
            async () => await this.commitTerminal(
              storyId,
              request,
              method,
              started!,
              runtime
            )
          );
          return { ...committed, value };
        } catch (error) {
          if (error instanceof ServiceError && error.code === "resource_busy") {
            throw providerOutcomeUnknown(request.mutationId);
          }
          throw error;
        }
      } catch (error) {
        if (error instanceof ProviderTerminalReplay) {
          return await this.races.replayTerminalSuccess(
            storyId,
            request,
            method,
            operation.replayValue
          );
        }
        throw error;
      }
    } finally {
      this.stories.releaseImagePins(storyId, pinnedImageObjectIds);
      releaseSnapshot();
    }
  }

  /** Recovery, idempotency and version admission, all before provider bytes. */
  private async open<Method extends ProviderMutationMethod, Value>(
    storyId: string,
    request: MutationCoordinatorRequest<StoryMutationTarget>,
    method: Method,
    receipt: StoryMutationReceipt,
    replayValue: ProviderStoryReplay<Value>,
    recoverStarted: ProviderStoryRun<Method, Value>["recoverStarted"],
    allowRecovery: boolean
  ): Promise<ProviderStoryAdmission<Method, Value>> {
    const pin: { release: (() => void) | null } = { release: null };
    try {
      return await this.stories.withAggregateSession(storyId, async (session) => {
        // An exact durable receipt owns any staged provider replacement.
        // Recover it before finalizing an older aggregate pointer; otherwise
        // that finalization mistakes the owned stage for a foreign one.
        const recoverCurrentMutationFirst = allowRecovery
          && (receipt.started?.method === method
            || receipt.prepared?.method === method);
        let terminal: Extract<MutationResult, { kind: "story" }> | null;
        if (recoverCurrentMutationFirst) {
          terminal = await this.recovery.recover(session, request, receipt);
          await this.recovery.finalizeAggregateTransaction(
            session,
            request.mutationId
          );
        } else {
          await this.recovery.finalizeAggregateTransaction(session, request.mutationId);
          terminal = await this.recovery.recover(session, request, receipt);
        }
        if (terminal !== null) {
          const story = await session.loadLive();
          return {
            kind: "replayed",
            commit: {
              story,
              result: terminal,
              aggregateVersion: storyAggregateVersion(session.snapshot)
            },
            value: await replayValue(session)
          };
        }
        const current = await this.ledger.loadStoryReceipt(
          request.scope,
          request.mutationId
        );
        requireUnacknowledgedProviderReceipt(current, request, method);
        const unresolved = session.snapshot.manifest.unresolvedProvider;
        if (allowRecovery && current.started !== null && recoverStarted !== undefined) {
          if (unresolved === null) {
            throw providerOutcomeUnknown(request.mutationId);
          }
          if (unresolved.mutationId !== request.mutationId
            || unresolved.fingerprintHash !== request.fingerprint) {
            await this.rejectUnresolvedProviderConflict(request, unresolved);
          }
          const recovered = await recoverStarted(session);
          const story = await session.loadLive();
          return {
            kind: "recovering",
            story,
            manifest: session.snapshot.manifest,
            started: current.started,
            value: recovered.value,
            effect: recovered.effect
          };
        }
        if (unresolved !== null) {
          await this.rejectUnresolvedProviderConflict(request, unresolved);
        }
        if (current.started !== null) {
          throw providerOutcomeUnknown(request.mutationId);
        }
        requireExpectedStoryVersion(
          session.snapshot,
          request.expectedAggregateVersion
        );
        const story = await session.loadLive();
        pin.release = this.activeStarts.pinSnapshot(
          this.stories,
          session,
          request.mutationId
        );
        return {
          kind: "open",
          story,
          manifest: session.snapshot.manifest,
          releaseSnapshot: pin.release
        };
      }, {
        allowRecovery
      });
    } catch (error) {
      pin.release?.();
      throw error;
    }
  }

  /** The unresolved-provider pointer is installed durably before network
   * bytes, so this reacquires the session for exactly that publication. */
  private async publishStarted(
    storyId: string,
    request: MutationCoordinatorRequest<StoryMutationTarget>,
    method: ProviderMutationMethod,
    imageObjectIds: readonly string[] = [],
    asideStartGuard?: {
      readonly expectedAsideDocumentId: Story["asideDocumentId"];
    },
    asideSessionStartGuard?: {
      readonly sessionId: string;
      readonly documentId: string | null;
      readonly anchor: AsideAnchor | null;
    } | null
  ): Promise<StartedMutationRecord> {
    return await this.stories.withAggregateSession(storyId, async (session) => {
      await this.recovery.finalizeAggregateTransaction(
        session,
        request.mutationId
      );
      const receipt = await this.ledger.loadStoryReceipt(
        request.scope,
        request.mutationId
      );
      requireUnacknowledgedProviderReceipt(receipt, request, method);
      if (receipt.prepared !== null) {
        const terminal = await this.recovery.recover(session, request, receipt);
        if (terminal !== null) throw new ProviderTerminalReplay();
        throw providerOutcomeUnknown(request.mutationId);
      }
      if (receipt.started !== null) throw providerOutcomeUnknown(request.mutationId);
      const unresolved = session.snapshot.manifest.unresolvedProvider;
      if (unresolved !== null) {
        await this.rejectUnresolvedProviderConflict(request, unresolved);
      }
      if (session.snapshot.manifest.kind !== "live") {
        throw new GenerationResultError(
          409,
          "The story was deleted before provider work began."
        );
      }
      const liveAsideDocumentId = "asideDocumentId" in session.snapshot.manifest.content
        ? session.snapshot.manifest.content.asideDocumentId
        : undefined;
      if (asideStartGuard !== undefined
        && liveAsideDocumentId !== asideStartGuard.expectedAsideDocumentId) {
        throw new GenerationResultError(
          409,
          "Side Notes changed before the answer was sent; nothing was saved. Try again."
        );
      }
      if (asideSessionStartGuard !== undefined && asideSessionStartGuard !== null) {
        const content = session.snapshot.manifest.content;
        const refs = "asideSessionRefs" in content
          ? [...content.asideSessionRefs, ...content.asideUnanchoredSessionRefs]
          : [];
        const ref = refs.find((candidate) => candidate.id === asideSessionStartGuard.sessionId);
        const candidateAnchor = ref === undefined
          ? asideSessionStartGuard.anchor
          : ref.anchor !== null
            ? ref.anchor
            : ref.originAnchor ?? null;
        const candidateNode = candidateAnchor === null
          ? undefined
          : content.nodes.find((node) => node.id === candidateAnchor.takeId);
        const currentAnchor = candidateNode !== undefined
          && !isChapterSummary(candidateNode)
          ? candidateAnchor
          : null;
        if ((ref?.documentId ?? null) !== asideSessionStartGuard.documentId
          || !sameAsideAnchor(currentAnchor, asideSessionStartGuard.anchor)) {
          throw new GenerationResultError(
            409,
            "This Aside session changed before the answer was sent; nothing was saved. Try again."
          );
        }
      }
      this.activeStarts.remember(
        storyId,
        request.mutationId,
        session.snapshot
      );
      const oldStateHash = session.snapshot.manifestHash;
      const record: StartedMutationRecord = {
        schema: 1,
        kind: "started",
        aggregateKey: request.scope,
        mutationId: request.mutationId,
        fingerprintHash: request.fingerprint,
        method,
        oldStateHash,
        createdAt: timestamp(this.now),
        ...(imageObjectIds.length === 0 ? {} : { imageObjectIds })
      };
      const manifest = reduceStoryV6({
        kind: "present",
        manifest: session.snapshot.manifest,
        manifestHash: oldStateHash
      }, {
        kind: "provider-started",
        expectedManifestHash: oldStateHash,
        provider: {
          mutationId: request.mutationId,
          fingerprintHash: request.fingerprint
        }
      });
      if (manifest === null) {
        throw new Error("Provider start removed its story aggregate");
      }
      await session.stageManifest(manifest);
      try {
        await this.ledger.writeStoryRecord(record);
      } catch (error) {
        await session.discardStagedManifest().catch(() => undefined);
        throw error;
      }
      await session.publishStagedManifest();
      return record;
    });
  }

  /** A different provider operation must not turn an active Fact consistency
   * check into an unknown-outcome recovery prompt. The check owns the
   * unresolved pointer until its terminal publication.
   */
  private async rejectUnresolvedProviderConflict(
    request: MutationCoordinatorRequest<StoryMutationTarget>,
    unresolved: ProviderPointer
  ): Promise<never> {
    if (unresolved.mutationId !== request.mutationId) {
      const receipt = await this.ledger.loadStoryReceipt(
        request.scope,
        unresolved.mutationId
      );
      const method = receipt.started?.method ?? receipt.prepared?.method;
      if (method === "checkFactConsistency") {
        throw new ServiceError(
          409,
          "Fact consistency is running. Wait for the check to finish before starting another provider request.",
          "resource_busy"
        );
      }
    }
    // Preserve the existing same-mutation and non-Fact recovery semantics.
    throw providerOutcomeUnknown(unresolved.mutationId);
  }

  private async commitTerminal<Method extends ProviderMutationMethod>(
    storyId: string,
    request: MutationCoordinatorRequest<StoryMutationTarget>,
    method: Method,
    started: StartedMutationRecord,
    runtime: ScopedProviderStoryRuntime<Method>
  ): Promise<Pick<
    ProviderStoryMutationCommit<never>,
    "story" | "result" | "aggregateVersion"
  >> {
    const outcome = await this.stories.withAggregateSession(storyId, async (session) => {
      await this.prepareTerminalPhase(session, request, method, started);
      if (session.snapshot.manifest.kind !== "live") {
        throw providerOutcomeUnknown(request.mutationId);
      }
      const effect = runtime.effect;
      if (effect === null) throw providerOutcomeUnknown(request.mutationId);
      const story = await session.loadLive();
      try {
        await applyProviderStoryEffect(
          story,
          effect,
          async (current, nodeId) => await session.hydratePath(current, nodeId)
        );
        const result = await this.commitTerminalOutcome(
          session,
          request,
          method,
          started,
          effect,
          { kind: "success", story }
        );
        return {
          story,
          result,
          aggregateVersion: storyAggregateVersion(session.snapshot)
        };
      } catch (error) {
        const terminal = terminalProviderConflict(error);
        if (terminal === null) throw error;
        await this.commitTerminalOutcome(
          session,
          request,
          method,
          started,
          null,
          { kind: "error", code: terminal.code }
        );
        throw terminal.error;
      }
    });
    // Only after the manifest and receipt above are durable, never before
    // (rollout plan). Runs in its own `ioQueue` turn, outside the aggregate
    // session claim `withAggregateSession` just released, so it can never
    // re-enter that same per-story queue. Best effort: the take already
    // committed durably, so a lease this call fails to remove is harmless.
    // It simply expires on its own schedule, and once the successor schema
    // is active the manifest's own Image Object ids protect the object
    // regardless.
    if (runtime.draftLeaseIds.length > 0) {
      try {
        await this.stories.consumeDraftLeases(storyId, runtime.draftLeaseIds);
      } catch (error) {
        console.warn(
          `Draft Lease cleanup failed after a committed generation for story ${storyId}: `
          + `${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    return outcome;
  }

  private async commitTerminalError(
    storyId: string,
    request: MutationCoordinatorRequest<StoryMutationTarget>,
    method: ProviderMutationMethod,
    started: StartedMutationRecord,
    code: PreparedDomainError
  ): Promise<void> {
    await this.stories.withAggregateSession(storyId, async (session) => {
      await this.prepareTerminalPhase(session, request, method, started);
      await this.commitTerminalOutcome(
        session,
        request,
        method,
        started,
        null,
        { kind: "error", code }
      );
    });
  }

  private async prepareTerminalPhase(
    session: StoryAggregateSession,
    request: MutationCoordinatorRequest<StoryMutationTarget>,
    method: ProviderMutationMethod,
    started: StartedMutationRecord
  ): Promise<void> {
    await this.recovery.finalizeAggregateTransaction(
      session,
      request.mutationId
    );
    const receipt = await this.ledger.loadStoryReceipt(
      request.scope,
      request.mutationId
    );
    requireUnacknowledgedProviderReceipt(receipt, request, method);
    if (receipt.started === null
      || hashStartedMutationRecord(receipt.started)
        !== hashStartedMutationRecord(started)) {
      throw corruptStoryReceipt(request.mutationId);
    }
    const unresolved = session.snapshot.manifest.unresolvedProvider;
    if (unresolved === null
      || unresolved.mutationId !== request.mutationId
      || unresolved.fingerprintHash !== request.fingerprint) {
      throw corruptStoryReceipt(request.mutationId);
    }
  }

  private async commitTerminalOutcome(
    session: StoryAggregateSession,
    request: MutationCoordinatorRequest<StoryMutationTarget>,
    method: ProviderMutationMethod,
    started: StartedMutationRecord,
    effect: PreparedProviderStoryEffect | null,
    outcome:
      | { kind: "success"; story: Story }
      | { kind: "error"; code: PreparedDomainError }
  ): Promise<Extract<MutationResult, { kind: "story" }>> {
    const oldStateHash = session.snapshot.manifestHash;
    // Read straight off `this.stories`, the same `StoryStore` this session
    // came from, rather than a second, independently settable activation
    // option: see `StoryStore`'s own `imageInputActivation` doc comment.
    const replacement = outcome.kind === "success"
      ? await session.prepareContent(outcome.story, {
        activation: this.stories.imageInputActivation,
        asideActivation: this.stories.asideActivation,
        ...(effect?.kind === "fact-consistency"
          ? { factConsistencyRun: effect.run }
          : {})
      })
      : null;
    const provider = {
      mutationId: request.mutationId,
      fingerprintHash: request.fingerprint
    } as const;
    const manifest = reduceStoryV6({
      kind: "present",
      manifest: session.snapshot.manifest,
      manifestHash: oldStateHash
    }, {
      kind: "provider-terminal-prepared",
      expectedManifestHash: oldStateHash,
      provider,
      outcome: replacement === null
        ? { kind: "error" }
        : {
          kind: "success",
          content: replacement.content,
          summary: replacement.summary
        }
    });
    if (manifest === null) {
      throw new Error("Provider terminal transition removed its story aggregate");
    }
    const formatted = formatStoryEnvelope(manifest);
    const prepared: PreparedUserMutationRecord = {
      schema: 1,
      kind: "prepared",
      purpose: "mutation",
      aggregateKey: request.scope,
      key: request.mutationId,
      fingerprintHash: request.fingerprint,
      method,
      oldStateHash,
      newStateHash: hashFormattedStoryEnvelope(formatted),
      startedRecordHash: hashStartedMutationRecord(started),
      result: outcome.kind === "success"
        ? storyResult(manifest)
        : {
          kind: "error",
          code: outcome.code,
          aggregateVersion: {
            kind: "story",
            revision: manifest.revision
          }
        },
      preparedAt: timestamp(this.now)
    };
    await commitPreparedStoryTransaction({
      session,
      ledger: this.ledger,
      manifest,
      formatted,
      prepared,
      now: this.now,
      hooks: this.hooks
    });
    return storyResult(manifest);
  }
}

/** A provider receipt owns cancellation provenance. Lower generation modules
 * only report their local result. */
function providerAbortFailure(
  operation: ProviderStoryRun<ProviderMutationMethod, unknown>
): ServiceError | null {
  const abort = classifyProviderAbort(operation.signal);
  return abort.kind === "none" ? null : abort.error;
}
