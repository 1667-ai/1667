import type { FactDependencyReport, FactDependencyRequest } from "./fact-dependencies.js";
import type { TakeComparison, TakeMerge, TakePair } from "./take-merge.js";
import type { StoryDirection } from "./story-advisors.js";
import type {
  TagStatus,
  ChapterBreak,
  CreateFactsRequest,
  FactStateInput,
  FactStatePatch,
  CreateNodeRequest,
  EditNodeRequest,
  FactPatch,
  GenerationSettings,
  ModelServerCheckResult,
  PasteStoryLineRequest,
  PruneUnusedTakesRequest,
  ReorderFactRequest,
  RewriteRequest,
  StoryPayload,
  StoryMarkdownExport,
  StoryNode,
  StorySummary,
  SwitchRequest,
  TakeFromCutRequest,
  TakeLineRead
} from "./types.js";
import type { ChatMessage } from "./prompt-plan.js";
import type { PromptTokenCount } from "./tokenize-source.js";
import type {
  DiscardPendingSettingsCommand,
  ModelDiscoveryResultV2,
  SaveSettingsCommand,
  SettingsMutationResult,
  SettingsView
} from "./settings-v2-types.js";
import type { ProviderProbeTarget } from "./provider-probe-route-v1.js";
import type { LorebookImport } from "./lorebook-entry.js";
import type { CardImportPlan } from "./card-import.js";
import type { FactBudgetDrop } from "./fact-budget.js";
import type { TokenProbabilityRecord } from "./token-probabilities.js";
import type { GenerationRecordSummary, ResolvedGenerationRecord } from "./generation-record.js";
import type { ReasoningRecord } from "./reasoning.js";
import type { SamplingBiasResolutionResult } from "./sampling-capabilities.js";
import type {
  DraftImageReference,
  SourceImageMediaType,
  StoryImageAttachment
} from "./image-attachment.js";

import type {
  ListStoriesPageInput,
  StoryCatalogPage
} from "./story-catalog.js";
import type { SearchRequest, SearchResponse } from "./story-search.js";
import type { StoryAggregateVersion } from "./story-aggregate-version.js";
import type { ProviderRecoveryContext } from "./provider-recovery.js";
import {
  AI_1667_BUILD_IDENTITY,
  type BuildIdentity
} from "./build-identity.js";
import type { FailureEnvelope } from "./failure-envelope.js";
import type {
  AsideAskResponse,
  AsideLegacyReadResponse,
  AsideReadResponse,
  AsideRetakeRequest,
  AsideSessionMutationRequest,
  AsideSessionMutationResponse
} from "./aside-transport.js";
import type { AsideAnchor } from "./aside-session.js";
import type { FactStateProposal, FactStateProposalRequest } from "./fact-state-proposals.js";
import type {
  FactConsistencyRun,
  FactConsistencyScope
} from "./fact-consistency-types.js";
export {
  isDiagnosticReference,
  type DiagnosticReference
} from "./diagnostic-reference.js";
export const LEGACY_WORKER_PROTOCOL_VERSION = 3;
export const PRE_Q_WORKER_PROTOCOL_VERSION = 4;
export const PREDECESSOR_WORKER_PROTOCOL_VERSION = 5;
export const PRE_DIAGNOSTIC_WORKER_PROTOCOL_VERSION = 6;
export const PRE_PROVIDER_RECOVERY_WORKER_PROTOCOL_VERSION = 7;
export const PRE_FACT_ACTIVATION_WORKER_PROTOCOL_VERSION = 8;
export const PRE_FACT_ORDER_PRIORITY_BUDGET_WORKER_PROTOCOL_VERSION = 9;
export const PRE_ASIDE_WORKER_PROTOCOL_VERSION = 10;
export const PRE_SETTINGS_SCHEMA5_WORKER_PROTOCOL_VERSION = 11;
export const PRE_ASIDE_REPROMPT_WORKER_PROTOCOL_VERSION = 12;
/** First worker protocol that accepts an edited Aside retake question. */
export const ASIDE_REPROMPT_WORKER_PROTOCOL_VERSION =
  PRE_ASIDE_REPROMPT_WORKER_PROTOCOL_VERSION + 1;
export const PRE_FACT_STATES_WORKER_PROTOCOL_VERSION = 13;
/** Last worker protocol before the Fact consistency routes and result payload. */
export const PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION = 14;
/** Last worker protocol before the read-only Fact State proposal request. */
export const PRE_FACT_STATE_PROPOSALS_WORKER_PROTOCOL_VERSION = 15;
/** Last worker protocol before advisor settings and suggestions. */
export const PRE_ADVISORS_WORKER_PROTOCOL_VERSION = 16;
export const PRE_TAKE_MERGE_WORKER_PROTOCOL_VERSION = 17;
/** Last worker protocol before concept settings and passage analysis. */
export const PRE_CONCEPTS_WORKER_PROTOCOL_VERSION = 18;
export const PRE_FACT_DEPENDENCIES_WORKER_PROTOCOL_VERSION = 19;
export const WORKER_PROTOCOL_VERSION = 20;
/** Exact provider recovery changes the status and acknowledgement inputs. */
export const MUTATION_INPUT_PROTOCOL_VERSION = WORKER_PROTOCOL_VERSION;
export const WORKER_BUILD_IDENTITY = AI_1667_BUILD_IDENTITY;
export const WORKER_UNARY_TIMEOUT_MS = 15_000;
export const WORKER_PROVIDER_CHECK_TIMEOUT_MS = 30_000;
/** Generation Record reads can scan a complete bounded history or resolve a
 * complete bounded source pipeline. Give these reads the transfer deadline. */
export const WORKER_GENERATION_RECORD_READ_TIMEOUT_MS = 120_000;
export const WORKER_MUTATION_DEADLINE_MS = 5 * 60_000;
export const WORKER_STREAM_DEADLINE_MS = 30 * 60_000;
export const WORKER_STARTUP_HEARTBEAT_MS = 2_000;
export const WORKER_STARTUP_LIVENESS_TIMEOUT_MS = 10_000;
export const WORKER_STARTUP_TIMEOUT_MS = 60_000;
export const WORKER_TERMINATION_CONFIRM_MS = 2_000;
export const WORKER_SHUTDOWN_GRACE_MS = 5_000;
/** Bound local durable work that must finish before cancellation delivery. */
export const WORKER_CANCEL_PERSISTENCE_TIMEOUT_MS = 2_000;
/** Stop ends live stream updates immediately. Give the provider, retained
 *  stream tail, and durable terminal settlement time to unwind before the
 *  main process treats the worker as unsafe. */
export const WORKER_CANCEL_GRACE_MS = 10_000;
export const WORKER_OPERATION_CAPACITY = 1_024;
export const WORKER_TERMINAL_RETENTION_MS = 5 * 60_000;
export const WORKER_MAX_OPERATION_SEQUENCE = (1n << 64n) - 1n;
export const MAX_DELTA_BATCH_BYTES = 32_768;
export const MAX_UNACKNOWLEDGED_DELTA_BATCHES = 8;
export const MAX_UNACKNOWLEDGED_DELTA_BYTES = MAX_DELTA_BATCH_BYTES * MAX_UNACKNOWLEDGED_DELTA_BATCHES;
export const DELTA_BATCH_WINDOW_MS = 16;
export const MUTATION_ID_RETRY_WINDOW_MS = 90 * 24 * 60 * 60 * 1_000;
export const MUTATION_ID_CLOCK_SKEW_MS = 5 * 60 * 1_000;

export function isCurrentWorkerInputProtocolVersion(
  value: unknown
): value is number {
  return value === PRE_DIAGNOSTIC_WORKER_PROTOCOL_VERSION
    || value === PRE_PROVIDER_RECOVERY_WORKER_PROTOCOL_VERSION
    || value === PRE_FACT_ACTIVATION_WORKER_PROTOCOL_VERSION
    || value === PRE_FACT_ORDER_PRIORITY_BUDGET_WORKER_PROTOCOL_VERSION
    || value === PRE_ASIDE_WORKER_PROTOCOL_VERSION
    || value === PRE_SETTINGS_SCHEMA5_WORKER_PROTOCOL_VERSION
    || value === PRE_ASIDE_REPROMPT_WORKER_PROTOCOL_VERSION
    || value === PRE_FACT_STATES_WORKER_PROTOCOL_VERSION
    || value === PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION
    || value === PRE_FACT_STATE_PROPOSALS_WORKER_PROTOCOL_VERSION
    || value === PRE_ADVISORS_WORKER_PROTOCOL_VERSION
    || value === PRE_TAKE_MERGE_WORKER_PROTOCOL_VERSION
    || value === PRE_CONCEPTS_WORKER_PROTOCOL_VERSION
    || value === PRE_FACT_DEPENDENCIES_WORKER_PROTOCOL_VERSION
    || value === WORKER_PROTOCOL_VERSION;
}

export function canonicalWorkerInputProtocolVersion(
  value: number
): number {
  return value === PRE_DIAGNOSTIC_WORKER_PROTOCOL_VERSION
    || value === PRE_PROVIDER_RECOVERY_WORKER_PROTOCOL_VERSION
    ? PRE_DIAGNOSTIC_WORKER_PROTOCOL_VERSION
    : value;
}

export interface WorkerMethodContract {
  listStories: { input: Record<string, never>; output: StorySummary[] };
  listStoriesPage: { input: ListStoriesPageInput; output: StoryCatalogPage };
  searchStories: { input: SearchRequest; output: SearchResponse };
  createStory: { input: { title?: string }; output: StoryPayload };
  loadStory: { input: { id: string }; output: StoryPayload };
  factDependencies: { input: FactDependencyRequest; output: FactDependencyReport };
  suggestFactStates: { input: FactStateProposalRequest; output: FactStateProposal[] };
  planFactConsistency: {
    input: { storyId: string; focusedPartId: string; scope: FactConsistencyScope };
    output: { partCount: number; requestCount: number; planToken: string };
  };
  checkFactConsistency: {
    input: {
      storyId: string;
      focusedPartId: string;
      scope: FactConsistencyScope;
      planToken: string;
    };
    /** `null` when the writer stopped the check. */
    output: { run: FactConsistencyRun; payload: StoryPayload } | null;
  };
  getFactConsistencyRun: {
    input: { storyId: string };
    output: FactConsistencyRun | null;
  };
  getUnknownOutcomeStatus: {
    input: {
      storyId: string;
      originalProviderMutationId: string;
      providerRecovery?: ProviderRecoveryContext;
    };
    output:
      | {
          state: "pending";
          aggregateVersion: StoryAggregateVersion;
          deleted: boolean;
        }
      | { state: "resolved"; deleted: boolean };
  };
  previewChapterBreakRemoval: {
    input: { storyId: string; breakId: string };
    output: {
      removedFingerprint: string;
      aggregateVersion: StoryAggregateVersion;
    };
  };
  renameStory: { input: { id: string; title: string }; output: StoryPayload };
  setAuthorsNote: { input: { storyId: string; note: string; depth?: number }; output: StoryPayload };
  setAuthorBrief: { input: { storyId: string; brief: string }; output: StoryPayload };
  setStoryAdvisors: { input: { storyId: string; descriptions: string }; output: StoryPayload };
  storyConcepts: {
    input: { storyId: string; scope: import("./concept-tags.js").ConceptScope; partId?: string; reviewedVersion: StoryAggregateVersion };
    output: import("./concept-tags.js").ConceptReport;
  };
  compareTakes: {
    input: { storyId: string; pair: TakePair; reviewedVersion: StoryAggregateVersion };
    output: TakeComparison;
  };
  suggestDirections: {
    input: { storyId: string; parentId: string | null; reviewedVersion: StoryAggregateVersion };
    output: readonly StoryDirection[];
  };
  /** budgetTokens: null clears the story's Facts budget. */
  setFactsBudget: { input: { storyId: string; budgetTokens: number | null }; output: StoryPayload };
  /** Adds to the routed profile's own phraseBias rather than replacing it
   *  (issue #341) — see the field comment on `Story.phraseBias`
   *  (shared/types.ts). An empty array clears it. Independent of
   *  `setBannedStrings`, the same way `setAuthorBrief` and `setFactsBudget`
   *  are independent of each other, so editing one story-level list never
   *  requires knowing the other's current value. */
  setPhraseBias: {
    input: {
      storyId: string;
      phraseBias: readonly { readonly phrase: string; readonly weight: number }[];
    };
    output: StoryPayload;
  };
  /** Same story-adds-to-profile relationship as `setPhraseBias`, for the
   *  banned-strings list. */
  setBannedStrings: {
    input: { storyId: string; bannedStrings: readonly string[] };
    output: StoryPayload;
  };
  autonameStory: { input: { id: string; expectedTitle: string }; output: StoryPayload };
  acknowledgeUnknownOutcomes: {
    input: {
      storyId: string;
      originalProviderMutationId: string;
      providerRecovery?: ProviderRecoveryContext;
    };
    output: StoryPayload | null;
  };
  deleteStory: { input: { id: string }; output: { ok: true } };
  exportOpenLoom: { input: { id: string }; output: import("./types.js").OpenLoomExport };
  exportMarkdown: { input: { id: string }; output: StoryMarkdownExport };
  /** Reads a stored diagnostic straight from the manifest and object store —
   *  never through StoryPayload, which carries presence only. A take with no
   *  stored record fails the request (typed 404 reason) rather than
   *  returning one. */
  getTokenProbabilities: { input: { storyId: string; nodeId: string }; output: TokenProbabilityRecord };
  /** Every Generation Record event on one take, oldest first, projected to
   *  what a history list needs — never the full prompt pipeline or effective
   *  parameters, which getGenerationRecord fetches per id on demand. See
   *  shared/generation-record.ts. */
  getGenerationRecords: { input: { storyId: string; nodeId: string }; output: GenerationRecordSummary[] };
  getGenerationRecord: { input: { storyId: string; nodeId: string; recordId: string }; output: ResolvedGenerationRecord };
  /** Reads a stored thought straight from the manifest and object store —
   *  never through StoryPayload, which carries presence only. A take with no
   *  stored thought fails the request (typed 404 reason) rather than
   *  returning one. */
  getReasoning: { input: { storyId: string; nodeId: string }; output: ReasoningRecord };
  /** A take's own line beyond the last part it shares with the story's
   *  current line — see `TakeLineRead`. */
  getTakeLine: { input: { storyId: string; nodeId: string }; output: TakeLineRead };
  switchLine: { input: { storyId: string; nodeId: string; options?: Omit<SwitchRequest, "nodeId"> }; output: StoryPayload };
  createNode: { input: { storyId: string; body: CreateNodeRequest }; output: StoryPayload };
  editNode: { input: { storyId: string; nodeId: string; body: EditNodeRequest }; output: StoryPayload };
  deleteNode: { input: { storyId: string; nodeId: string; expectedSubtreeCount: number }; output: StoryPayload };
  pruneUnusedTakes: { input: { storyId: string; body: PruneUnusedTakesRequest }; output: StoryPayload };
  takeFromCut: { input: { storyId: string; nodeId: string; body: TakeFromCutRequest }; output: StoryPayload };
  /** `nodeId` is the paste target: the story part the copied line attaches
   *  below. */
  pasteStoryLine: { input: { storyId: string; nodeId: string; body: PasteStoryLineRequest }; output: StoryPayload };
  putBookmark: { input: { storyId: string; nodeId: string; name: string; label: TagStatus }; output: StoryPayload };
  deleteBookmark: { input: { storyId: string; nodeId: string }; output: StoryPayload };
  createFact: { input: { storyId: string; body: CreateFactsRequest }; output: StoryPayload };
  patchFact: { input: { storyId: string; factId: string; body: FactPatch }; output: StoryPayload };
  deleteFact: { input: { storyId: string; factId: string }; output: StoryPayload };
  createFactState: {
    input: { storyId: string; factId: string; body: FactStateInput };
    output: StoryPayload;
  };
  patchFactState: {
    input: { storyId: string; factId: string; stateId: string; body: FactStatePatch };
    output: StoryPayload;
  };
  deleteFactState: {
    input: { storyId: string; factId: string; stateId: string };
    output: StoryPayload;
  };
  reorderFact: {
    input: { storyId: string; factId: string; body: ReorderFactRequest };
    output: StoryPayload;
  };
  createChapterBreak: {
    input: { storyId: string; parentPartId: string; title: string };
    output: { payload: StoryPayload; breakId: string };
  };
  renameChapterBreak: { input: { storyId: string; breakId: string | null; title: string }; output: StoryPayload };
  moveChapterBreak: { input: { storyId: string; breakId: string; parentPartId: string }; output: StoryPayload };
  removeChapterBreak: {
    input: {
      storyId: string;
      breakId: string;
      removedFingerprint: string;
    };
    output: { payload: StoryPayload; removed: { break: ChapterBreak; summaries: StoryNode[] } };
  };
  restoreChapterBreak: {
    input: { storyId: string; breakId: string; removed: { break: ChapterBreak; summaries: StoryNode[] } };
    output: StoryPayload;
  };
  summarizeChapter: { input: { storyId: string; breakId: string }; output: StoryPayload };
  getSettings: { input: Record<string, never>; output: SettingsView };
  saveSettings: { input: { command: SaveSettingsCommand }; output: SettingsMutationResult };
  discardPendingSettings: {
    input: { command: DiscardPendingSettingsCommand };
    output: SettingsMutationResult;
  };
  checkModelServer: { input: { settings: ProviderProbeTarget }; output: ModelServerCheckResult };
  probeContextWindow: { input: { settings: ProviderProbeTarget }; output: { contextWindow: number | null } };
  discoverModels: { input: { settings: ProviderProbeTarget }; output: ModelDiscoveryResultV2 };
  /** Runs the exact same tokenize-and-merge resolution the provider request
   * uses (server/sampling-phrase-bias.ts), for one draft's phraseBias and
   * bannedStrings at a time — one call per editor session or commit, not
   * one per phrase, so the editor's preview and the request can never
   * compute different token IDs for the same draft. `settings` is a
   * provider-probe target, the same shape checkModelServer/
   * probeContextWindow take, because a llama-cpp route resolves against a
   * live tokenize probe on that server (server/context-probe.ts) rather
   * than a local allow-list — this is a provider probe for that preset, not
   * always the pure local computation it used to be. */
  resolveSamplingBias: {
    input: {
      settings: ProviderProbeTarget;
      logitBias: Readonly<Record<string, number>>;
      phraseBias: readonly { readonly phrase: string; readonly weight: number }[];
      bannedStrings: readonly string[];
      /** The one story's own overlay, when the caller is the story editor
       *  rather than the profile editor (issue #341) — combined with the
       *  above the same way a request combines them, so the story editor's
       *  preview can never disagree with what the request actually sends. */
      storyPhraseBias?: readonly { readonly phrase: string; readonly weight: number }[];
      storyBannedStrings?: readonly string[];
    };
    output: SamplingBiasResolutionResult;
  };
  /** No settings and no story id: the count always measures the backend's own
   * effective prose route, the same one a continuation would use. */
  countPromptTokens: { input: { messages: readonly ChatMessage[] }; output: PromptTokenCount };
  importSillyTavern: { input: { jsonl: string }; output: { payload: StoryPayload; fidelity: readonly string[] } };
  importMarkdown: { input: { markdown: string; defaultTitle?: string }; output: StoryPayload };
  importNovelAI: { input: { storyContainerJson: string }; output: { payload: StoryPayload; fidelity: readonly string[] } };
  importOpenLoom: { input: { jsonText: string }; output: { payload: StoryPayload; fidelity: readonly string[] } };
  importScenario: { input: { jsonText: string }; output: { payload: StoryPayload; fidelity: readonly string[] } };
  importLorebook: { input: { storyId: string; archiveBytes: Uint8Array }; output: { payload: StoryPayload; importResult: LorebookImport } };
  importCard: { input: { storyId: string; cardBytes: Uint8Array }; output: { payload: StoryPayload; plan: CardImportPlan } };
  continueStory: {
    input: {
      storyId: string;
      instruction: string;
      genId: string;
      target: {
        parentId?: string | null;
        appendTo?: string;
        expectedTextHash?: string;
        alternative?: import("./token-continuation.js").TokenAlternative;
        merge?: TakeMerge;
        advisorDirections?: readonly string[];
      };
      /** Ordered Draft Image references for the take being generated, beside
       *  `instruction` and `genId` rather than inside `target`: `target` is
       *  a closed union about append versus parent, and images are neither.
       *  Absent or empty means no new Draft Images; a Retake's inherited
       *  attachments are never submitted here, the server derives them from
       *  the current manifest. See `shared/image-attachment.ts`. */
      images?: readonly DraftImageReference[];
    };
    /** droppedFacts is what admission actually shed to fit the fixed prompt —
     *  empty both when nothing had to give and when a crash-recovery replay
     *  has no way to know. See server/generation-admission.ts. */
    output: { payload: StoryPayload; droppedFacts: readonly FactBudgetDrop[] } | null;
  };
  rewriteNode: { input: { storyId: string; nodeId: string; body: RewriteRequest }; output: string | null };
  /** Settle a stopped or timed-out rewrite's stashed partial (issue #339).
   * `streamedDigest` identifies the exact prose the caller watched stream;
   * the server commits only when it matches the stashed record. null = nothing was
   * stashed or the bytes differ; nothing changed. */
  commitPartialRewrite: {
    input: { storyId: string; nodeId: string; streamedDigest: string; attemptId: string };
    output: { payload: StoryPayload; nodeId: string } | null;
  };
  createSummaryTake: {
    input: { storyId: string; body: { nodeId: string; offset?: number; expected?: string } };
    /** `narrowedTo` is the point actually summarized, when it differs from
     *  the one the request named — the requested prefix alone did not leave
     *  room for its summary, so the server chose the latest earlier point
     *  that does (server/summary-take.ts's `fittingSummaryPoint`, issue
     *  #139). Null both when the requested point already fit and when a
     *  crash-recovery replay has no way to know, the same "nothing to
     *  report" shape `continueStory`'s `droppedFacts` uses above. */
    output: { nodeId: string; narrowedTo: { nodeId: string; offset: number | null } | null } | null;
  };
  /** Read the complete bounded Aside document for one story. */
  getAside: {
    input: { storyId: string; anchor?: AsideAnchor | null };
    output: AsideLegacyReadResponse | AsideReadResponse;
  };
  /** Stream one Aside question. Null means no answer text was saved. */
  askAside: {
    input: {
      storyId: string;
      question: string;
      /** Absent keeps the v1 story-wide document path. */
      anchor?: AsideAnchor | null;
      /** Present selects an existing v2 session for the ask. */
      sessionId?: string;
    };
    output: AsideLegacyReadResponse | AsideAskResponse | null;
  };
  /** Clear every Side Note for one story. */
  clearAside: {
    input: { storyId: string };
    output: StoryPayload;
  };
  /** Delete, reset, or clear one selected v2 Aside session. */
  asideSessionMutation: {
    input: AsideSessionMutationRequest;
    output: AsideSessionMutationResponse;
  };
  /** Stream a replacement for the selected v2 session's last answer. */
  retakeAside: {
    input: AsideRetakeRequest;
    output: AsideAskResponse | null;
  };
  /** Stage one Source Image as a Draft Image: normalize it, store the
   *  result as a content-addressed Image Object, and publish a Draft Lease
   *  that keeps it alive. NOT a story mutation — it carries no `mutationId`
   *  and no `expectedAggregateVersion`, and it must never join
   *  `MutatingWorkerMethod`: the durable outbox serializes a mutation
   *  intent with `JSON.stringify` (server/mutation-outbox.ts), which would
   *  turn `bytes` into an index object. The embedded transport carries
   *  `bytes` through structured clone, unchanged. */
  stageStoryImage: {
    input: {
      storyId: string;
      mediaType: SourceImageMediaType;
      bytes: Uint8Array;
    };
    output: { leaseId: string; attachment: StoryImageAttachment };
  };
  /** Idempotently remove one Draft Lease. Releasing an absent or already
   *  expired lease succeeds with no error. NOT a story mutation, for the
   *  same reason as `stageStoryImage`. */
  releaseStoryImage: {
    input: { storyId: string; leaseId: string };
    output: { ok: true };
  };
}

export type WorkerMethod = keyof WorkerMethodContract;
export type WorkerInput<M extends WorkerMethod> = WorkerMethodContract[M]["input"];
export type WorkerOutput<M extends WorkerMethod> = WorkerMethodContract[M]["output"];

export type MutatingWorkerMethod =
  | "createStory" | "renameStory" | "setAuthorsNote" | "setAuthorBrief" | "setStoryAdvisors" | "setFactsBudget" | "setPhraseBias" | "setBannedStrings" | "autonameStory" | "acknowledgeUnknownOutcomes"
  | "deleteStory" | "switchLine"
  | "createNode" | "editNode" | "deleteNode" | "pruneUnusedTakes" | "takeFromCut" | "pasteStoryLine"
  | "putBookmark" | "deleteBookmark" | "createFact" | "patchFact" | "deleteFact" | "createFactState" | "patchFactState" | "deleteFactState" | "reorderFact"
  | "createChapterBreak" | "renameChapterBreak" | "moveChapterBreak" | "removeChapterBreak" | "restoreChapterBreak" | "summarizeChapter"
  | "importSillyTavern" | "importMarkdown" | "importNovelAI" | "importOpenLoom" | "importScenario" | "importLorebook" | "importCard" | "continueStory" | "rewriteNode" | "commitPartialRewrite" | "createSummaryTake"
  | "askAside" | "clearAside" | "asideSessionMutation" | "retakeAside" | "checkFactConsistency";

export const STREAM_METHODS: ReadonlySet<WorkerMethod> = new Set([
  "continueStory", "rewriteNode", "createSummaryTake", "askAside", "retakeAside",
  // Streams progress, not text: see `FACT_CONSISTENCY_PROGRESS_MARK`.
  "checkFactConsistency"
]);

/** Provider-backed calls share the long generation deadline even when their
 * response is unary rather than delta-streamed. */
export const GENERATION_METHODS: ReadonlySet<WorkerMethod> = new Set([
  ...STREAM_METHODS,
  "suggestDirections",
  "storyConcepts",
  "compareTakes",
  "summarizeChapter",
  "suggestFactStates",
  "factDependencies"
]);

export const PROVIDER_CHECK_METHODS: ReadonlySet<WorkerMethod> = new Set([
  "checkModelServer",
  "probeContextWindow",
  "discoverModels",
  "resolveSamplingBias",
  "countPromptTokens"
]);

export const GENERATION_RECORD_READ_METHODS: ReadonlySet<WorkerMethod> = new Set([
  "getGenerationRecords",
  "getGenerationRecord"
]);

export const MUTATING_METHODS: ReadonlySet<MutatingWorkerMethod> = new Set([
  "createStory", "renameStory", "setAuthorsNote", "setAuthorBrief", "setStoryAdvisors", "setFactsBudget", "setPhraseBias", "setBannedStrings", "autonameStory", "acknowledgeUnknownOutcomes",
  "deleteStory", "switchLine",
  "createNode", "editNode", "deleteNode", "pruneUnusedTakes", "takeFromCut", "pasteStoryLine",
  "putBookmark", "deleteBookmark", "createFact", "patchFact", "deleteFact", "createFactState", "patchFactState", "deleteFactState", "reorderFact",
  "createChapterBreak", "renameChapterBreak", "moveChapterBreak", "removeChapterBreak", "restoreChapterBreak", "summarizeChapter",
  "importSillyTavern", "importMarkdown", "importNovelAI", "importOpenLoom", "importScenario", "importLorebook", "importCard", "continueStory", "rewriteNode", "commitPartialRewrite", "createSummaryTake",
  "askAside", "clearAside", "asideSessionMutation", "retakeAside", "checkFactConsistency"
]);

export function isMutatingWorkerMethod(method: WorkerMethod): method is MutatingWorkerMethod {
  return MUTATING_METHODS.has(method as MutatingWorkerMethod);
}

/**
 * Mutations that never contact a provider and mutate exactly one existing
 * story aggregate. Losing one to a crash costs the user one keypress, so they
 * use the local durability tier: one atomic manifest publish, with no caller
 * outbox intent, no legacy receipt, and no ledger prepared/completed pair.
 *
 * Everything else keeps the full exactly-once pipeline: provider-backed
 * mutations must never re-bill or lose streamed prose, and the lifecycle
 * mutations (create/import/delete/acknowledge) anchor creation records,
 * reaper tombstones, and the provider-fence protocol in the ledger.
 */
export const LOCAL_DURABILITY_MUTATION_METHODS = [
  "renameStory", "setAuthorsNote", "setAuthorBrief", "setStoryAdvisors", "setFactsBudget", "setPhraseBias", "setBannedStrings", "switchLine",
  "createNode", "editNode", "deleteNode", "pruneUnusedTakes", "takeFromCut", "pasteStoryLine", "commitPartialRewrite",
  "putBookmark", "deleteBookmark", "createFact", "patchFact", "deleteFact", "createFactState", "patchFactState", "deleteFactState", "reorderFact",
  "createChapterBreak", "renameChapterBreak", "moveChapterBreak", "removeChapterBreak", "restoreChapterBreak", "importLorebook", "importCard",
  "clearAside"
] as const satisfies readonly MutatingWorkerMethod[];

export type LocalDurabilityMutationMethod =
  typeof LOCAL_DURABILITY_MUTATION_METHODS[number];

const LOCAL_DURABILITY_METHOD_SET: ReadonlySet<string> =
  new Set(LOCAL_DURABILITY_MUTATION_METHODS);

/** Membership in the local method set. Necessary for the manifest-only
 * marker but not sufficient: `isManifestOnlyDurabilityEligible` also
 * inspects the input, because some local methods can carry content that
 * exists nowhere else durable. */
export function isLocalDurabilityMutation(
  method: WorkerMethod
): method is LocalDurabilityMutationMethod {
  return LOCAL_DURABILITY_METHOD_SET.has(method);
}

/**
 * The single marker predicate, shared by the transport (where the marker is
 * set instead of a durable intent) and the worker's request parser (where a
 * marked request outside this contract is rejected). A request is eligible
 * for the manifest-only tier only when losing it to a crash re-costs at most
 * one human action. Two local methods can embed content whose only durable
 * copy would be the outbox intent, so they keep the full tier:
 *
 * - `createNode` with a `genId` settles a stopped generation; its text is
 *   paid streamed prose held only in caller memory.
 * - `removeChapterBreak` detaches summary Generation Records. Its receipt
 *   keeps their object graph live until a later restore can publish it again.
 * - `restoreChapterBreak` re-installs removed summary nodes whose text may
 *   be paid provider output already deleted from the store.
 * - `commitPartialRewrite` settles a stopped or timed-out rewrite; its
 *   text is paid streamed prose held only in process memory.
 * - `importLorebook` and `importCard` need the full receipt to preserve the
 *   plan that the committed import performed.
 *
 * Malformed inputs are not eligible: they fail toward the full tier, whose
 * validation rejects them with the mutation identity durably fenced.
 */
export function isManifestOnlyDurabilityEligible(
  method: WorkerMethod,
  input: unknown
): method is LocalDurabilityMutationMethod {
  if (!isLocalDurabilityMutation(method)) return false;
  if (method === "removeChapterBreak" || method === "restoreChapterBreak") return false;
  if (method === "commitPartialRewrite") return false;
  if (method === "importLorebook" || method === "importCard") return false;
  if (method === "createNode") return !createNodeCarriesGeneration(input);
  return true;
}

function createNodeCarriesGeneration(input: unknown): boolean {
  if (input === null || typeof input !== "object") return true;
  const body = (input as Record<string, unknown>).body;
  if (body === null || typeof body !== "object") return true;
  const genId = (body as Record<string, unknown>).genId;
  return genId !== undefined && genId !== null;
}

export type ServiceOwnedSettingsMutationMethod = "saveSettings" | "discardPendingSettings";
const SERVICE_OWNED_SETTINGS_MUTATIONS: ReadonlySet<ServiceOwnedSettingsMutationMethod> = new Set([
  "saveSettings",
  "discardPendingSettings"
]);

/** These commands carry their own durable identity and must bypass the legacy
 * worker mutation receipt/outbox envelope. */
export function isServiceOwnedSettingsMutation(
  method: WorkerMethod
): method is ServiceOwnedSettingsMutationMethod {
  return SERVICE_OWNED_SETTINGS_MUTATIONS.has(method as ServiceOwnedSettingsMutationMethod);
}

export function isWorkerMutationMethod(
  method: WorkerMethod
): method is MutatingWorkerMethod | ServiceOwnedSettingsMutationMethod {
  return isMutatingWorkerMethod(method) || isServiceOwnedSettingsMutation(method);
}

export interface WorkerOperationId {
  readonly workerInstanceId: string;
  readonly sequence: bigint;
}

export type WorkerOperationState =
  | "running"
  | "completed"
  | "canceled"
  | "failed"
  | "unknown";

export type WorkerCancelReason = "user" | "deadline" | "shutdown";

const WORKER_INSTANCE_ID_PATTERN = /^[0-9a-f]{32}$/;

export function isWorkerInstanceId(value: unknown): value is string {
  return typeof value === "string" && WORKER_INSTANCE_ID_PATTERN.test(value);
}

export function isWorkerOperationId(value: unknown): value is WorkerOperationId {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const id = value as Record<string, unknown>;
  return Object.keys(id).length === 2
    && isWorkerInstanceId(id.workerInstanceId)
    && typeof id.sequence === "bigint"
    && id.sequence >= 1n
    && id.sequence <= WORKER_MAX_OPERATION_SEQUENCE;
}

export function workerOperationKey(id: WorkerOperationId): string {
  return `${id.workerInstanceId}:${id.sequence}`;
}

export function sameWorkerOperationId(
  left: WorkerOperationId,
  right: WorkerOperationId
): boolean {
  return left.workerInstanceId === right.workerInstanceId
    && left.sequence === right.sequence;
}

export type MainToWorkerMessage =
  | {
      type: "bootstrap";
      dataDir: string;
      externalDataLock: true;
      /**
       * The machine tier, resolved by the parent so a platform that cannot
       * provide one reports it through the CLI rather than through a dead
       * worker. Absent only for a directly-posted bootstrap in tests.
       */
      machineDir?: string;
      /** The in-process Vault Key. It never crosses a network boundary. */
      vaultKey?: Uint8Array;
      /** Echo unexpected embedded errors to stderr as well as the private log. */
      printLogs?: true;
      /** Main created this directory during startup, so the worker fills it
       * with the starter stories. Absent on every later run. */
      freshDataDirectory?: true;
    }
  | {
      type: "request";
      id: WorkerOperationId;
      method: WorkerMethod;
      input: unknown;
      /** Schema that encoded `input`; retained outbox records may use v3. */
      protocolVersion: number;
      deadlineMs: number;
      mutationId?: string;
      expectedAggregateVersion?: unknown;
      /**
       * Explicit local-durability-tier marker. The transport sets it only on
       * a fresh call it did not record in the durable outbox, so a request
       * that arrives without it — an outbox replay, an older build, or the
       * HTTP path — always takes the full receipt/ledger pipeline. The tier
       * is selected by this marker, never inferred from the method.
       */
      durability?: "manifest-only";
    }
  | { type: "ack"; id: WorkerOperationId; sequence: number }
  | { type: "cancel"; id: WorkerOperationId; reason: WorkerCancelReason }
  | { type: "status"; id: WorkerOperationId }
  | { type: "terminalAck"; id: WorkerOperationId }
  | { type: "shutdown" };

export type WorkerToMainMessage =
  | {
      type: "starting";
      protocolVersion: number;
      buildIdentity: BuildIdentity;
      workerInstanceId: string;
    }
  | {
      type: "ready";
      protocolVersion: number;
      buildIdentity: BuildIdentity;
      workerInstanceId: string;
    }
  | { type: "result"; id: WorkerOperationId; value: unknown }
  | {
      type: "error";
      id: WorkerOperationId;
      failure: FailureEnvelope;
      mutationOutcome?: "terminal" | "uncertain";
      providerMutationId?: string;
      /** Legacy terminal tail. Current workers publish reclaimed text as
       * bounded delta messages before this terminal. */
      unsentText?: string;
    }
  | {
      type: "delta";
      id: WorkerOperationId;
      sequence: number;
      text: string;
      /** Present only when `text` is model reasoning ("thinking") rather
       *  than story prose — absent means prose, exactly as before this
       *  field existed. A reasoning delta still consumes the same
       *  monotonic `sequence` and the same ack/credit window as a prose
       *  delta; only the channel differs. `tokenCount` is the running total
       *  for the whole reasoning stream so far. */
      reasoning?: { tokenCount: number };
    }
  | {
      type: "complete";
      id: WorkerOperationId;
      value: unknown;
      /** Legacy terminal tail. Current workers publish reclaimed text as
       * bounded delta messages before this terminal. */
      stoppedText?: string;
    }
  | {
      type: "operation";
      id: WorkerOperationId;
      state: WorkerOperationState;
      terminal: boolean;
    }
  | { type: "protocolError"; failure: FailureEnvelope }
  | { type: "stopped" };

const METHODS: ReadonlySet<string> = new Set<WorkerMethod>([
  "listStories", "listStoriesPage", "searchStories", "createStory", "loadStory",
  "planFactConsistency", "checkFactConsistency", "getFactConsistencyRun", "suggestFactStates", "factDependencies",
  "suggestDirections",
  "storyConcepts",
  "compareTakes",
  "getUnknownOutcomeStatus", "previewChapterBreakRemoval",
  "renameStory", "setAuthorsNote", "setAuthorBrief", "setStoryAdvisors", "setFactsBudget", "setPhraseBias", "setBannedStrings", "autonameStory",
  "acknowledgeUnknownOutcomes", "deleteStory",
  "exportOpenLoom", "exportMarkdown", "getTokenProbabilities", "getGenerationRecords", "getGenerationRecord", "getReasoning", "getTakeLine",
  "switchLine", "createNode", "editNode", "deleteNode", "pruneUnusedTakes", "takeFromCut", "pasteStoryLine",
  "putBookmark", "deleteBookmark", "createFact", "patchFact", "deleteFact", "createFactState", "patchFactState", "deleteFactState", "reorderFact", "getSettings",
  "createChapterBreak", "renameChapterBreak", "moveChapterBreak", "removeChapterBreak", "restoreChapterBreak", "summarizeChapter",
  "saveSettings", "discardPendingSettings", "checkModelServer", "probeContextWindow",
  "discoverModels", "resolveSamplingBias", "countPromptTokens",
  "importSillyTavern", "importMarkdown", "importNovelAI", "importOpenLoom", "importScenario", "importLorebook", "importCard", "continueStory",

  "rewriteNode", "commitPartialRewrite", "createSummaryTake",
  "stageStoryImage", "releaseStoryImage",
  "getAside", "askAside", "clearAside", "asideSessionMutation", "retakeAside"
]);

export function isWorkerMethod(value: unknown): value is WorkerMethod {
  return typeof value === "string" && METHODS.has(value);
}

export function messageByteLength(value: unknown): number | null {
  try {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? null : new TextEncoder().encode(encoded).byteLength;
  } catch {
    return null;
  }
}
