import { advisorDescriptionError } from "./story-advisors.js";
import { assertStoryAggregateVersion } from "./story-aggregate-version.js";
import type { SubscriptionProtocolV2 } from "./settings-v2-types.js";
import { isValidAuthorsNoteDepth, MAX_AUTHORS_NOTE_CHARS, MAX_AUTHORS_NOTE_DEPTH } from "./authors-note.js";
import { MAX_AUTHOR_BRIEF_CHARS } from "./author-brief.js";
import { hasUnpairedSurrogate, unicodeScalarLength } from "./unicode.js";
import { FactActivationError } from "./fact-metadata.js";
import { parseFactMetadata } from "./fact-validation.js";
import { assertStoryImageAttachments, type StoryImageAttachment } from "./image-attachment.js";
import type { FactActivation, FactPriority, FactRecursion, FactSecondaryMode } from "./fact-metadata.js";
import {
  SamplingValidationError,
  validateSamplingBannedStrings,
  validateSamplingPhraseBias
} from "./sampling-validation-policy.js";
import type { SamplingPhraseBiasEntryV2 } from "./settings-v2-types.js";
import type { AsideSessionRef } from "./aside-session.js";
import type { FactState } from "./fact-state.js";
import { normalizeFactName } from "./fact-name.js";

export interface TextRange {
  /** UTF-16 offsets, matching String.slice and textarea selection offsets. */
  start: number;
  end: number;
}

/** The spans introduced or replaced by a direct author edit. An empty range
 *  list still identifies a deletion-only variant as human-made. */
export interface HumanEditAttribution {
  source: "human";
  ranges: TextRange[];
  /** User-perceived (grapheme) characters removed. Absent when none or unknown. */
  deletedCharacters?: number;
}

/** Keep persisted and rendered attribution bounded for pathological edits. */
export const MAX_HUMAN_EDIT_RANGES = 256;

/** Keep persisted and rendered rewritten spans bounded, in the spirit of
 *  MAX_HUMAN_EDIT_RANGES — the two lists are unrelated in meaning but face
 *  the same pathological-edit risk. */
export const MAX_REWRITTEN_SPANS = 256;

/** Keep a node's generation-record history bounded. A node accumulates one
 *  entry per request event that created or changed it — an append, an
 *  in-place rewrite — not per story part, so this is generous relative to
 *  MAX_REWRITTEN_SPANS while still refusing a pathological append loop. */
export const MAX_GENERATION_RECORD_IDS = 4_096;

/** The v2 presence projection can expose both 10,000-ref buckets plus one
 * virtual V1 session. This transport bound does not change either persisted
 * bucket's cap. */
const MAX_ASIDE_PRESENCE_ITEMS = 20_001;
const MAX_ASIDE_PRESENCE_IDENTIFIER_SCALARS = 1_024;

export const MAX_FACTS = 128;
/** Maximum number of states one Fact can carry. */
export const MAX_FACT_STATES = 32;
// Raised from 4,000 (issue-driven): the character ceiling is no longer meant
// to be the writer-visible constraint on Fact size. NovelAI and SillyTavern
// World Info both govern entry size by token budget, not a character cap, and
// `selectFactsWithinBudget` (shared/fact-budget.ts) already drops an
// over-budget Fact whole rather than truncating it — so the token budget does
// the real governing here too. Fact text is content-addressed and carried by
// `revisionId` in the hash-pinned schema (scripts/story-schema-definition.ts
// `StoredFactV5`), so this constant is free to move without a schema bump or
// a data migration.
export const MAX_FACT_TEXT_CHARS = 100_000;
export const MAX_FACT_TAG_CHARS = 48;

export type { FactActivation, FactPriority, FactRecursion, FactSecondaryMode };

export interface FactInput {
  /** Optional display metadata. Empty or null clears the name. */
  name?: string | null;
  tag?: string | null;
  text: string;
  /** Anchor for the first state. Absent means story-wide. */
  anchorPartId?: string | null;
  activation?: FactActivation;
  keys?: string[];
  secondaryKeys?: string[];
  secondaryMode?: FactSecondaryMode;
  scanDepth?: number;
  recursion?: FactRecursion;
  /** Default "normal" when omitted. */
  priority?: FactPriority;
  /** Positive estimated-token cap; a Fact over its own cap is dropped, never truncated. */
  budgetTokens?: number;
  sourcePartId?: string;
}

export interface FactPatch {
  /** Empty or null clears the display name. */
  name?: string | null;
  tag?: string | null;
  text?: string;
  activation?: FactActivation;
  keys?: string[];
  secondaryKeys?: string[] | null;
  secondaryMode?: FactSecondaryMode | null;
  scanDepth?: number | null;
  recursion?: FactRecursion | null;
  priority?: FactPriority;
  /** null clears a previously set per-Fact budget. */
  budgetTokens?: number | null;
}

export type FactMetadataPatch = Omit<FactPatch, "text">;

/** Wire body of POST /api/stories/:id/facts/:factId/states. Exactly one of
 * `text` and `ends` is required. */
export interface FactStateInput {
  text?: string;
  ends?: true;
  anchorPartId?: string | null;
  /** Fact metadata saved atomically with this state. */
  metadata?: FactMetadataPatch;
}

/** Wire body of PATCH /api/stories/:id/facts/:factId/states/:stateId. A
 * value is optional only when the Anchor is being changed. */
export interface FactStatePatch {
  text?: string;
  ends?: true;
  anchorPartId?: string | null;
  /** Fact metadata saved atomically with this state. */
  metadata?: FactMetadataPatch;
}

/** Wire body of POST /api/stories/:id/facts. */
export type CreateFactsRequest = FactInput | { facts: FactInput[] };

/** Wire body of POST /api/stories/:id/facts/:factId/reorder. */
export interface ReorderFactRequest {
  /** The Fact's new position among story.facts, 0-based. Clamped server-side. */
  toIndex: number;
}

export interface StoryFact {
  id: string;
  /** Optional display metadata; it does not affect activation or identity. */
  name?: string;
  tag: string | null;
  /** Canonical branch-scoped state list. Every Fact has at least one state. */
  states: FactState[];
  activation: FactActivation;
  keys: string[];
  /** Gate keys. Empty or absent means no gate. */
  secondaryKeys?: string[];
  secondaryMode?: FactSecondaryMode;
  scanDepth?: number;
  recursion?: FactRecursion;
  createdAt: string;
  updatedAt: string;
  /** Shedding rank under window pressure; absent means "normal". */
  priority?: FactPriority;
  /** Estimated-token cap on this Fact alone; absent means uncapped. */
  budgetTokens?: number;
  sourcePartId?: string;
}

export interface CoveredExtent {
  fromPartId: string;
  toPartId: string;
}

export interface ChapterBreak {
  id: string;
  parentPartId: string;
  title: string;
  createdAt: string;
}

export interface StoryNode {
  id: string;
  /** null = a root: a take of the story's beginning. */
  parentId: string | null;
  instruction: string;
  text: string;
  model: string;
  createdAt: string;
  /** Set on any in-place mutation (human edit, rewrite, append). */
  updatedAt?: string;
  /** Human-edit spans of the current text. */
  attribution?: HumanEditAttribution | null;
  /** Spans of the current text that a rewrite replaced. A node can carry both
   *  human spans and rewritten spans at once — writing over a rewritten span
   *  reclaims it as human, and the two lists move independently — so this
   *  cannot live inside `attribution`. Absent means no rewritten spans. */
  rewrittenSpans?: TextRange[];
  /** This take began when the user typed at a seam (or composer Write). */
  human?: true;
  /** Reusing this instruction requires the two source takes. */
  mergeInstruction?: true;
  genId?: string;
  role?: "summary";
  chapterBreakId?: string;
  coveredExtent?: CoveredExtent;
  madeAt?: string;
  editedByUser?: true;
  /** This take's captured token probabilities. Presence only — the record
   *  itself is fetched on demand via
   *  GET /api/stories/:id/nodes/:nodeId/token-probabilities, never carried
   *  automatically with the story. See shared/token-probabilities.ts. */
  tokenProbabilities?: true;
  /** Ordered ids of every Generation Record event that created or changed
   *  this node — an append, an in-place rewrite — oldest first. A node with
   *  no model-request history (an old, human, or imported take) has none.
   *  Each record is fetched on demand via
   *  GET /api/stories/:id/nodes/:nodeId/generation-records/:recordId, never
   *  carried automatically with the story. See shared/generation-record.ts.
   *  Domain `Story.nodes` and undo/restore responses carry this list; the
   *  wire `StoryPayload.path` never does — see `StoryPathNode`. */
  generationRecordIds?: string[];
  /** This take's captured reasoning ("thought"). Presence only — the record
   *  itself is fetched on demand via
   *  GET /api/stories/:id/nodes/:nodeId/reasoning, never carried
   *  automatically with the story. See shared/reasoning.ts. */
  reasoning?: true;
  /** This take's Image Attachments, in the successor story schema only. Unlike
   *  `reasoning`, the full ordered list travels with the story. Each entry is
   *  already small and bounded, so there is no separate on-demand fetch.
   *  Absence means no images. An empty array is invalid. See
   *  shared/image-attachment.ts. */
  imageAttachments?: readonly StoryImageAttachment[];
  /** Which child continues the line through this node. null = no preference
   *  recorded (leaf, or story ends here on purpose). Must be a child's id. */
  activeChildId: string | null;
}

/** `StoryPayload.path`'s node shape: the same take the reader already has,
 *  minus its Generation Record id list. A path node is prose already in
 *  hand — its Generation Record history is fetched on demand (see
 *  `GenerationRecordSummary` and `loadGenerationRecordSummaries`), so the
 *  ordered id list itself never needs to travel with the story, only a
 *  count. Mirrors `NodeStub.generationRecordCount`; computed once, in
 *  `buildStoryPayload`, in place of `StoryNode.generationRecordIds`. The two
 *  fields are mutually exclusive by construction: a path node can carry a
 *  count, a domain or undo/restore `StoryNode` can carry ids, and neither
 *  shape has room for the other. */
export type StoryPathNode = Omit<StoryNode, "generationRecordIds"> & {
  generationRecordCount?: number;
};

export const TAG_STATUSES = ["", "Canon", "Alt", "Draft", "Discarded", "Summary"] as const;

export type TagStatus = (typeof TAG_STATUSES)[number];

export function isTagStatus(value: string): value is TagStatus {
  return (TAG_STATUSES as readonly string[]).includes(value);
}

/** A name and status pinned to the end of one story line: the only durable
 * handle on a version of the story. An untagged line has no name beyond its
 * first few words and no protection from pruning.
 *
 * Not to be confused with `StoryFact.tag`, which is a short label on a single
 * fact. This tags a story line; that labels a fact. */
export interface Tag {
  /** The tagged leaf. One tag per node. */
  nodeId: string;
  name: string;
  status: TagStatus;
  color: string;
  createdAt: string;
}

export const MAX_RECENT_LINES = 5;

interface NodeStubBase {
  id: string;
  /** Text identity for checked stories, including takes outside the path. */
  readonly revisionId?: string;
  parentId: string | null;
  preview: string;
  words: number;
  tokens: number;
  childCount: number;
  leafCount: number;
  lastTouched: string;
  updatedAt?: string;
  human?: true;
  /** See StoryNode.tokenProbabilities. */
  tokenProbabilities?: true;
  /** How many Generation Record events this node has. Absent or 0 means none.
   *  A count only — see StoryNode.generationRecordIds for the ordered ids,
   *  fetched on demand. */
  generationRecordCount?: number;
  /** See StoryNode.reasoning. */
  reasoning?: true;
  /** Presence only, mirroring `reasoning` and `tokenProbabilities`. See
   *  StoryNode.imageAttachments. */
  images?: true;
  hasInstruction: boolean;
  activeChildId: string | null;
}

/** Ordinary prose and legacy summary-take stubs. A legacy role:"summary"
 * node has no chapterBreakId and remains valid protocol-v3 data. */
export interface OrdinaryNodeStub extends NodeStubBase {
  role?: "summary";
  chapterBreakId?: undefined;
  text?: string;
  instruction?: string;
  coveredExtent?: CoveredExtent;
  madeAt?: string;
  editedByUser?: true;
}

/** Provider-ready chapter summary guaranteed by HTTP protocol v3. */
export interface ChapterSummaryNodeStub extends NodeStubBase {
  role: "summary";
  chapterBreakId: string;
  text: string;
  instruction: string;
  coveredExtent?: CoveredExtent;
  madeAt?: string;
  editedByUser?: true;
}

export type NodeStub = OrdinaryNodeStub | ChapterSummaryNodeStub;

export function isChapterSummaryNodeStub(node: NodeStub): node is ChapterSummaryNodeStub {
  return node.chapterBreakId !== undefined;
}

export interface StoryPayload {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  origin?: StoryOrigin;
  authorsNote?: string;
  /** How many story parts from the end the note lands before. Absent means
   *  the default placement (immediately before the last part). See
   *  `resolveAuthorsNoteDepth`. */
  authorsNoteDepth?: number;
  /** Story-scoped override of `writing.defaultAuthorBrief`; absent falls back
   *  to the machine-wide value. See `resolveAuthorBrief`. */
  authorBrief?: string;
  advisorDescriptions?: string;
  /** Adds to the routed profile's own `phraseBias`, rather than replacing it
   *  — a vault-wide list of habits to avoid stays useful while one story
   *  adds its own words (issue #341). A story entry that conflicts with a
   *  profile entry overrides it instead of blocking the request; a conflict
   *  between two entries in the same scope still blocks, exactly as a
   *  profile-only conflict always has. See
   *  `server/sampling-phrase-bias.ts`'s `combineSamplingBiasSources`, the
   *  one place that combines the two scopes, for the exact rule. Absent
   *  means the story contributes nothing beyond the profile's own value. */
  phraseBias?: readonly SamplingPhraseBiasEntryV2[];
  /** Same story-adds-to-profile relationship as `phraseBias`, for the
   *  banned-strings list. */
  bannedStrings?: readonly string[];
  firstChapterTitle?: string;
  nodes: NodeStub[];
  path: StoryPathNode[];
  activeRootId: string | null;
  tags: Tag[];
  recentNodeIds: string[];
  facts: StoryFact[];
  /** Estimated-token cap across every emitted Fact; absent means uncapped. */
  factsBudgetTokens?: number;
  chapterBreaks: ChapterBreak[];
  /** Present only on a part-deletion response. Counts Fact States removed
   * with the deleted subtree; states are never re-anchored. */
  factStatesRemoved?: number;
  /** Creation results belong to the response. A subsequent read omits them. */
  readonly createdNodeId?: string;
  readonly createdFactIds?: readonly string[];
  readonly createdFactStateId?: string;
  /** Successor-Q optimistic-concurrency token. Predecessor responses omit it. */
  aggregateVersion?: import("./story-aggregate-version.js").StoryAggregateVersion;
  /**
   * Presence only: this story has a non-null Aside document. Side Note text
   * is never on the payload; load it through getAside.
   */
  hasAside?: true;
  /** Presence only for the additive v2 session store. */
  hasAsideSessions?: true;
  /** Presence only for the latest Fact consistency run. Findings are read
   * through the dedicated run endpoint and never travel with this payload. */
  hasFactConsistencyRun?: true;
  /**
   * Take-scoped Aside session counts for READ. The anchor ids are immutable
   * story node ids; the ordinal fields are display projections only.
   */
  asidePresence?: StoryAsidePresence;
}

/** One take in the READ Aside presence summary. */
export interface StoryAsidePresenceAnchor {
  readonly partId: string;
  readonly takeId: string;
  readonly sessionCount: number;
  readonly partNumber?: number;
  readonly takeIndex?: number;
  readonly takeCount?: number;
}

/** Additive v2 summary. Legacy payloads omit this field. */
export interface StoryAsidePresence {
  readonly anchors: readonly StoryAsidePresenceAnchor[];
  readonly unanchoredCount: number;
}

/** Markdown hand-off plus exact notices for content the export omits. */
export interface StoryMarkdownExport {
  readonly markdown: string;
  readonly fidelity: readonly string[];
}

/** Runtime protocol-v3 boundary. Call once when an HTTP payload enters the
 * client; presentation and request projection can then trust NodeStub's union. */
export function assertPromptReadyStoryPayload(value: unknown): asserts value is StoryPayload {
  const candidate = requireRecord(value, "The server did not return a story payload.");
  if (!Array.isArray(candidate.nodes)) throw new Error("The server did not return a story payload.");
  // Lead with the protocol-v3 diagnostic even when an incompatible fixture is
  // otherwise incomplete; this is the one field older servers cannot supply.
  for (const item of candidate.nodes) {
    const node = requireRecord(item, "The server returned an invalid story node stub.");
    if (node.chapterBreakId === undefined) continue;
    if (
      typeof node.chapterBreakId !== "string"
      || node.role !== "summary"
      || typeof node.text !== "string"
      || typeof node.instruction !== "string"
    ) {
      throw new Error(`Chapter summary ${node.id} is not provider-ready; reconnect to a protocol-v3 server.`);
    }
  }
  requireStrings(candidate, "story payload", "id", "title", "createdAt", "updatedAt");
  requireNullableString(candidate, "activeRootId", "story payload");
  const path = requireArray(candidate, "path", "story payload");
  const tags = requireArray(candidate, "tags", "story payload");
  const recentNodeIds = requireArray(candidate, "recentNodeIds", "story payload");
  const facts = requireArray(candidate, "facts", "story payload");
  const chapterBreaks = requireArray(candidate, "chapterBreaks", "story payload");
  candidate.nodes.forEach(assertNodeStub);
  path.forEach(assertStoryPathNode);
  tags.forEach(assertTag);
  if (!recentNodeIds.every((id) => typeof id === "string")) {
    throw new Error("The server returned invalid story payload.recentNodeIds.");
  }
  facts.forEach(assertStoryFact);
  optionalString(candidate, "createdNodeId", "story payload");
  optionalString(candidate, "createdFactStateId", "story payload");
  if (candidate.createdFactIds !== undefined && (!Array.isArray(candidate.createdFactIds)
    || !candidate.createdFactIds.every(id => typeof id === "string" && id.length > 0))) {
    invalidField("story payload", "createdFactIds");
  }
  if (candidate.factsBudgetTokens !== undefined) {
    requirePositiveInteger(candidate.factsBudgetTokens, "story payload", "factsBudgetTokens");
  }
  if (candidate.factStatesRemoved !== undefined) {
    if (typeof candidate.factStatesRemoved !== "number"
      || !Number.isSafeInteger(candidate.factStatesRemoved)
      || candidate.factStatesRemoved < 0) {
      invalidField("story payload", "factStatesRemoved");
    }
  }
  chapterBreaks.forEach(assertChapterBreak);
  if (candidate.origin !== undefined) assertStoryOrigin(candidate.origin);
  if (
    candidate.firstChapterTitle !== undefined
    && typeof candidate.firstChapterTitle !== "string"
  ) {
    throw new Error("The server returned an invalid story payload.firstChapterTitle.");
  }
  assertAuthorsNote(candidate.authorsNote);
  assertAuthorsNoteDepth(candidate.authorsNoteDepth);
  assertAuthorBrief(candidate.authorBrief);
  if (candidate.advisorDescriptions !== undefined
    && (typeof candidate.advisorDescriptions !== "string" || advisorDescriptionError(candidate.advisorDescriptions))) {
    invalidField("story payload", "advisorDescriptions");
  }
  assertStoryPhraseBias(candidate.phraseBias);
  assertStoryBannedStrings(candidate.bannedStrings);
  optionalLiteral(candidate, "hasFactConsistencyRun", true, "story payload");
  if (candidate.asidePresence !== undefined) {
    assertStoryAsidePresence(candidate.asidePresence);
  }
  if (candidate.aggregateVersion !== undefined) {
    assertStoryAggregateVersion(
      candidate.aggregateVersion,
      "story payload.aggregateVersion"
    );
  }
}

function assertStoryAsidePresence(value: unknown): asserts value is StoryAsidePresence {
  const presence = requireRecord(
    value,
    "The server returned an invalid story payload.asidePresence."
  );
  const anchors = requireArray(presence, "anchors", "story payload.asidePresence");
  if (anchors.length > MAX_ASIDE_PRESENCE_ITEMS) {
    throw new Error(
      `The server returned an invalid story payload.asidePresence.anchors: must contain at most ${MAX_ASIDE_PRESENCE_ITEMS.toLocaleString()} items.`
    );
  }
  anchors.forEach((value, index) => {
    const label = `story payload.asidePresence.anchors[${index}]`;
    const anchor = requireRecord(
      value,
      `The server returned an invalid ${label}.`
    );
    assertStoryAsidePresenceIdentifier(anchor.partId, label, "partId");
    assertStoryAsidePresenceIdentifier(anchor.takeId, label, "takeId");
    if (
      typeof anchor.sessionCount !== "number"
      || !Number.isSafeInteger(anchor.sessionCount)
      || anchor.sessionCount < 0
      || anchor.sessionCount > MAX_ASIDE_PRESENCE_ITEMS
    ) {
      invalidField(label, "sessionCount");
    }
    for (const field of ["partNumber", "takeIndex", "takeCount"] as const) {
      if (anchor[field] === undefined) continue;
      requirePositiveInteger(anchor[field], label, field);
    }
  });
  if (
    typeof presence.unanchoredCount !== "number"
    || !Number.isSafeInteger(presence.unanchoredCount)
    || presence.unanchoredCount < 0
    || presence.unanchoredCount > MAX_ASIDE_PRESENCE_ITEMS
  ) {
    invalidField("story payload.asidePresence", "unanchoredCount");
  }
}

function assertStoryAsidePresenceIdentifier(
  value: unknown,
  label: string,
  field: string
): asserts value is string {
  if (
    typeof value !== "string"
    || value.length === 0
    || hasUnpairedSurrogate(value)
    || unicodeScalarLength(value, MAX_ASIDE_PRESENCE_IDENTIFIER_SCALARS + 1)
      > MAX_ASIDE_PRESENCE_IDENTIFIER_SCALARS
  ) {
    invalidField(label, field);
  }
}

function assertNodeStub(value: unknown): void {
  const node = requireRecord(value, "The server returned an invalid story node stub.");
  requireStrings(node, "story node stub", "id", "preview", "lastTouched");
  requireNullableString(node, "parentId", "story node stub");
  requireNullableString(node, "activeChildId", "story node stub");
  requireNumbers(node, "story node stub", "words", "tokens", "childCount", "leafCount");
  if (typeof node.hasInstruction !== "boolean") invalidField("story node stub", "hasInstruction");
  optionalString(node, "updatedAt", "story node stub");
  if (node.revisionId !== undefined) assertTextRevision(node.revisionId);
  optionalString(node, "text", "story node stub");
  optionalString(node, "instruction", "story node stub");
  optionalString(node, "madeAt", "story node stub");
  optionalLiteral(node, "human", true, "story node stub");
  optionalLiteral(node, "editedByUser", true, "story node stub");
  optionalLiteral(node, "tokenProbabilities", true, "story node stub");
  if (node.generationRecordCount !== undefined) {
    requirePositiveInteger(node.generationRecordCount, "story node stub", "generationRecordCount");
  }
  if (node.generationRecordIds !== undefined) {
    throw new Error("The server returned Generation Record ids in a story node stub.");
  }
  optionalLiteral(node, "reasoning", true, "story node stub");
  optionalLiteral(node, "images", true, "story node stub");
  optionalLiteral(node, "role", "summary", "story node stub");
  if (node.chapterBreakId !== undefined && typeof node.chapterBreakId !== "string") {
    invalidField("story node stub", "chapterBreakId");
  }
  if (node.coveredExtent !== undefined) assertCoveredExtent(node.coveredExtent, "story node stub.coveredExtent");
}

const OBJECT_HASH_PATTERN = /^[a-f0-9]{64}$/u;

function assertTextRevision(value: unknown): void {
  if (typeof value !== "string" || !OBJECT_HASH_PATTERN.test(value)) {
    throw new Error("The server returned an invalid text revision.");
  }
}

/** Fields shared by every `StoryNode`-shaped wire value, regardless of
 *  whether the caller wants the domain shape (`generationRecordIds` intact)
 *  or the path shape (`generationRecordCount` only). Each field beyond this
 *  common set is checked by the caller. */
function assertStoryNodeShape(node: Record<string, unknown>, label: string): void {
  requireStrings(node, label, "id", "instruction", "text", "model", "createdAt");
  requireNullableString(node, "parentId", label);
  requireNullableString(node, "activeChildId", label);
  for (const field of ["updatedAt", "genId", "chapterBreakId", "madeAt"] as const) {
    optionalString(node, field, label);
  }
  optionalLiteral(node, "human", true, label);
  optionalLiteral(node, "mergeInstruction", true, label);
  optionalLiteral(node, "editedByUser", true, label);
  optionalLiteral(node, "tokenProbabilities", true, label);
  optionalLiteral(node, "reasoning", true, label);
  optionalLiteral(node, "role", "summary", label);
  if (node.imageAttachments !== undefined) {
    assertStoryImageAttachments(node.imageAttachments, `${label}.imageAttachments`);
  }
  if (node.coveredExtent !== undefined) assertCoveredExtent(node.coveredExtent, `${label}.coveredExtent`);
  if (node.attribution !== undefined && node.attribution !== null) {
    const attribution = requireRecord(node.attribution, "The server returned invalid human attribution.");
    if (attribution.source !== "human" || !Array.isArray(attribution.ranges)) {
      throw new Error("The server returned invalid human attribution.");
    }
    for (const value of attribution.ranges) {
      const range = requireRecord(value, "The server returned an invalid human attribution range.");
      requireNumbers(range, "human attribution range", "start", "end");
    }
    if (attribution.deletedCharacters !== undefined) {
      requireNumber(attribution.deletedCharacters, "human attribution", "deletedCharacters");
    }
  }
  if (node.rewrittenSpans !== undefined) {
    if (!Array.isArray(node.rewrittenSpans)) {
      throw new Error("The server returned an invalid rewritten span list.");
    }
    for (const value of node.rewrittenSpans) {
      const range = requireRecord(value, "The server returned an invalid rewritten span.");
      requireNumbers(range, "rewritten span", "start", "end");
    }
  }
}

/** Boundary assertion for a domain-shaped `StoryNode`: `Story.nodes`
 *  entries and the full-fidelity nodes chapter-break undo/restore carries
 *  (see `RemovedChapterBreak.summaries`). May carry `generationRecordIds`;
 *  never carries the wire-only `generationRecordCount` projection — that
 *  belongs to `StoryPathNode` alone. */
export function assertStoryNode(value: unknown): asserts value is StoryNode {
  const node = requireRecord(value, "The server returned an invalid story node.");
  assertStoryNodeShape(node, "story node");
  if (node.generationRecordCount !== undefined) {
    throw new Error("The server returned a Generation Record count on a story node.");
  }
  if (node.generationRecordIds !== undefined) {
    if (
      !Array.isArray(node.generationRecordIds)
      || node.generationRecordIds.length === 0
      || node.generationRecordIds.length > MAX_GENERATION_RECORD_IDS
      || node.generationRecordIds.some((id) => typeof id !== "string" || !OBJECT_HASH_PATTERN.test(id))
    ) {
      throw new Error("The server returned invalid story node Generation Record ids.");
    }
  }
}

/** Boundary assertion for `StoryPayload.path` entries: the reader's own
 *  prose, wire-only. Never carries `generationRecordIds` — only the count
 *  projection `buildStoryPayload` computes in its place. */
export function assertStoryPathNode(value: unknown): asserts value is StoryPathNode {
  const node = requireRecord(value, "The server returned an invalid story path node.");
  assertStoryNodeShape(node, "story path node");
  if (node.generationRecordIds !== undefined) {
    throw new Error("The server returned Generation Record ids in a story path.");
  }
  if (node.generationRecordCount !== undefined) {
    requirePositiveInteger(node.generationRecordCount, "story path node", "generationRecordCount");
  }
}

/** Caps `TakeLineRead.parts` (see below): far enough past a fork to be
 *  read, never carried automatically with the story. */
export const MAX_TAKE_LINE_PARTS = 12;

/** `getTakeLine`'s result: a take's own line beyond the last part it shares
 *  with `StoryPayload.path`, the reader's current line — `StoryPayload.path`
 *  carries only the current line's prose, so a compare view needs this read
 *  to see an off-path take's text. A take whose line starts at another root
 *  take still resolves, with `forkIndex` -1, rather than 404ing. */
export interface TakeLineRead {
  /** Index on the story's current line of the last part the take's line
   *  shares with it; -1 when the take's line starts at another root take. */
  readonly forkIndex: number;
  /** Parts of the take's line after the fork, in reading order, ending at
   *  the take. At most `MAX_TAKE_LINE_PARTS`: when there are more, these are
   *  the ones nearest the take. */
  readonly parts: readonly StoryPathNode[];
  /** Parts between the fork and `parts[0]` that the result leaves out. */
  readonly skipped: number;
}

/** Boundary assertion for `getTakeLine`'s result. */
export function assertTakeLineRead(value: unknown): asserts value is TakeLineRead {
  const read = requireRecord(value, "The server returned an invalid take line.");
  if (typeof read.forkIndex !== "number" || !Number.isSafeInteger(read.forkIndex) || read.forkIndex < -1) {
    invalidField("take line", "forkIndex");
  }
  if (typeof read.skipped !== "number" || !Number.isSafeInteger(read.skipped) || read.skipped < 0) {
    invalidField("take line", "skipped");
  }
  requireArray(read, "parts", "take line").forEach(assertStoryPathNode);
}

function assertTag(value: unknown): void {
  const tag = requireRecord(value, "The server returned an invalid tag.");
  requireStrings(tag, "tag", "nodeId", "name", "status", "color", "createdAt");
  if (typeof tag.status !== "string" || !isTagStatus(tag.status)) invalidField("tag", "status");
}

function assertStoryFact(value: unknown): void {
  const fact = requireRecord(value, "The server returned an invalid fact.");
  requireStrings(fact, "fact", "id", "activation", "createdAt", "updatedAt");
  if (Object.hasOwn(fact, "text")) {
    throw new Error("The server returned an invalid fact: top-level text is not allowed; use states.");
  }
  if (fact.name !== undefined) {
    try {
      if (normalizeFactName(fact.name, "Fact name") !== fact.name) {
        throw new Error("Fact name must be trimmed and non-empty when present");
      }
    } catch (error) {
      throw new Error(`The server returned an invalid fact: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (fact.tag !== null && typeof fact.tag !== "string") invalidField("fact", "tag");
  if (fact.activation !== "always" && fact.activation !== "keyed") invalidField("fact", "activation");
  if (!Array.isArray(fact.keys)) invalidField("fact", "keys");
  assertFactStates(fact.states, "fact states");
  try {
    parseFactMetadata(fact, "fact");
  } catch (error) {
    if (error instanceof FactActivationError) throw new Error(`The server returned an invalid fact: ${error.message}`);
    throw error;
  }
  if (fact.budgetTokens !== undefined) requirePositiveInteger(fact.budgetTokens, "fact", "budgetTokens");
  optionalString(fact, "sourcePartId", "fact");
}

function assertFactStates(value: unknown, label: string): asserts value is FactState[] {
  if (!Array.isArray(value) || value.length === 0) invalidField("fact", "states");
  if (value.length > MAX_FACT_STATES) throw new Error(`The server returned invalid ${label}: too many states.`);
  const ids = new Set<string>();
  const anchors = new Set<string | undefined>();
  let textScalars = 0;
  for (const item of value) {
    const state = requireRecord(item, `The server returned an invalid ${label} entry.`);
    requireStrings(state, label, "id", "createdAt", "updatedAt");
    if (state.revisionId !== undefined) assertTextRevision(state.revisionId);
    if (ids.has(state.id as string)) throw new Error(`The server returned invalid ${label}: duplicate state id.`);
    ids.add(state.id as string);
    if (state.anchorPartId !== undefined) {
      if (typeof state.anchorPartId !== "string") invalidField(label, "anchorPartId");
    }
    const anchor = state.anchorPartId as string | undefined;
    if (anchors.has(anchor)) throw new Error(`The server returned invalid ${label}: duplicate state anchor.`);
    anchors.add(anchor);
    if (state.ends === true) {
      if (Object.hasOwn(state, "text")) invalidField(label, "text");
      continue;
    }
    if (Object.hasOwn(state, "ends")) invalidField(label, "ends");
    if (typeof state.text !== "string" || state.text.trim().length === 0) invalidField(label, "text");
    if (hasUnpairedSurrogate(state.text)) invalidField(label, "text");
    textScalars += unicodeScalarLength(state.text, MAX_FACT_TEXT_CHARS + 1);
    if (textScalars > MAX_FACT_TEXT_CHARS) throw new Error(`The server returned invalid ${label}: aggregate text is too large.`);
  }
}

function requirePositiveInteger(value: unknown, label: string, field: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) invalidField(label, field);
}

export function assertChapterBreak(value: unknown): asserts value is ChapterBreak {
  const chapterBreak = requireRecord(value, "The server returned an invalid chapter break.");
  requireStrings(chapterBreak, "chapter break", "id", "parentPartId", "title", "createdAt");
}

function assertStoryOrigin(value: unknown): void {
  const origin = requireRecord(value, "The server returned an invalid story origin.");
  requireStrings(origin, "story origin", "storyId", "storyTitle", "partId", "createdAt");
  if (origin.offset !== null) requireNumber(origin.offset, "story origin", "offset");
}

function assertCoveredExtent(value: unknown, label: string): void {
  const extent = requireRecord(value, `The server returned an invalid ${label}.`);
  requireStrings(extent, label, "fromPartId", "toPartId");
}

/** The one place every reader and validator checks "is this a JSON object,
 * not an array or null." */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(message);
  return value;
}

function requireArray(value: Record<string, unknown>, field: string, label: string): unknown[] {
  if (!Array.isArray(value[field])) invalidField(label, field);
  return value[field] as unknown[];
}

function requireStrings(value: Record<string, unknown>, label: string, ...fields: string[]): void {
  for (const field of fields) if (typeof value[field] !== "string") invalidField(label, field);
}

function requireNumbers(value: Record<string, unknown>, label: string, ...fields: string[]): void {
  for (const field of fields) requireNumber(value[field], label, field);
}

function requireNumber(value: unknown, label: string, field: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) invalidField(label, field);
}

function requireNullableString(value: Record<string, unknown>, field: string, label: string): void {
  if (value[field] !== null && typeof value[field] !== "string") invalidField(label, field);
}

function optionalString(value: Record<string, unknown>, field: string, label: string): void {
  if (value[field] !== undefined && typeof value[field] !== "string") invalidField(label, field);
}

function optionalLiteral(
  value: Record<string, unknown>, field: string, literal: string | true, label: string
): void {
  if (value[field] !== undefined && value[field] !== literal) invalidField(label, field);
}

function invalidField(label: string, field: string): never {
  throw new Error(`The server returned an invalid ${label}.${field}.`);
}

/** Where a branched story was forked from — enough to reconstruct a tree later. */
export interface StoryOrigin {
  storyId: string;
  storyTitle: string;
  partId: string;
  /** Character offset inside the origin part where the copy was cut; null = the full part was kept. */
  offset: number | null;
  createdAt: string;
}

export interface Story {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  origin?: StoryOrigin;
  authorsNote?: string;
  /** How many story parts from the end the note lands before. Absent means
   *  the default placement (immediately before the last part). See
   *  `resolveAuthorsNoteDepth`. */
  authorsNoteDepth?: number;
  /** Story-scoped override of `writing.defaultAuthorBrief`; absent falls back
   *  to the machine-wide value. See `resolveAuthorBrief`. */
  authorBrief?: string;
  advisorDescriptions?: string;
  /** See the field comment on the same name in `StoryPayload`. */
  phraseBias?: readonly SamplingPhraseBiasEntryV2[];
  /** See the field comment on the same name in `StoryPayload`. */
  bannedStrings?: readonly string[];
  /** Chapter one has no opening break to carry a name, so it carries one here.
   * Absent means unnamed, and an unnamed chapter one reads as the story. */
  firstChapterTitle?: string;
  nodes: StoryNode[];
  activeRootId: string | null;
  tags: Tag[];
  recentNodeIds: string[];
  facts: StoryFact[];
  /** Estimated-token cap across every emitted Fact; absent means uncapped. */
  factsBudgetTokens?: number;
  chapterBreaks: ChapterBreak[];
  /**
   * Content-addressed Aside document id. Absent means this story has never
   * written an Aside document. Null means the document was cleared. The
   * Side Note text itself is never on this object; load it through getAside.
   */
  asideDocumentId?: string | null;
  /** Text-free refs for anchored v2 sessions. The refs are additive to the
   * V9 `asideDocumentId` slot, which remains the legacy v1 object. */
  asideSessionRefs?: readonly AsideSessionRef[];
  /** Text-free refs for pruned or migrated unanchored sessions. */
  asideUnanchoredSessionRefs?: readonly AsideSessionRef[];
  /** Content-addressed latest Fact consistency run id. The run body stays in
   * its own object leaf and is never carried by StoryPayload. */
  factConsistencyRunId?: string | null;
}

function assertAuthorsNote(value: unknown): void {
  if (value === undefined) return;
  if (typeof value !== "string") invalidField("story payload", "authorsNote");
  if (hasUnpairedSurrogate(value)) {
    throw new Error("The server returned an invalid story payload.authorsNote: contains an unpaired Unicode surrogate.");
  }
  if (unicodeScalarLength(value, MAX_AUTHORS_NOTE_CHARS) > MAX_AUTHORS_NOTE_CHARS) {
    throw new Error(
      `The server returned an invalid story payload.authorsNote: must contain at most ${MAX_AUTHORS_NOTE_CHARS.toLocaleString()} Unicode scalar values.`
    );
  }
}

function assertAuthorsNoteDepth(value: unknown): void {
  if (value === undefined) return;
  if (!isValidAuthorsNoteDepth(value)) {
    throw new Error(
      `The server returned an invalid story payload.authorsNoteDepth: must be an integer from 1 to ${MAX_AUTHORS_NOTE_DEPTH}.`
    );
  }
}

function assertAuthorBrief(value: unknown): void {
  if (value === undefined) return;
  if (typeof value !== "string") invalidField("story payload", "authorBrief");
  if (hasUnpairedSurrogate(value)) {
    throw new Error("The server returned an invalid story payload.authorBrief: contains an unpaired Unicode surrogate.");
  }
  if (unicodeScalarLength(value, MAX_AUTHOR_BRIEF_CHARS) > MAX_AUTHOR_BRIEF_CHARS) {
    throw new Error(
      `The server returned an invalid story payload.authorBrief: must contain at most ${MAX_AUTHOR_BRIEF_CHARS.toLocaleString()} Unicode scalar values.`
    );
  }
}

function assertStoryPhraseBias(value: unknown): void {
  if (value === undefined) return;
  try {
    validateSamplingPhraseBias(value, "story payload.phraseBias");
  } catch (error) {
    if (!(error instanceof SamplingValidationError)) throw error;
    throw new Error(`The server returned an invalid story payload.phraseBias: ${error.message}`);
  }
}

function assertStoryBannedStrings(value: unknown): void {
  if (value === undefined) return;
  try {
    validateSamplingBannedStrings(value, "story payload.bannedStrings");
  } catch (error) {
    if (!(error instanceof SamplingValidationError)) throw error;
    throw new Error(`The server returned an invalid story payload.bannedStrings: ${error.message}`);
  }
}

export interface StorySummary {
  id: string;
  title: string;
  updatedAt: string;
  partCount: number;
  /** Words stored across all prose branches. Shared ancestors count once. */
  words: number;
  forked: boolean;
  lineCount: number;
  /** Successor-Q optimistic-concurrency token. Predecessor responses omit it. */
  aggregateVersion?: import("./story-aggregate-version.js").StoryAggregateVersion;
}

export interface SwitchRequest {
  nodeId: string;
  expectedLineFingerprint?: string;
  stopAtNode?: boolean;
}

interface CreateNodeRequestBase {
  text: string;
  instruction?: string;
}

export interface CreateChildNodeRequest extends CreateNodeRequestBase {
  parentId: string | null;
  /** Saving a stopped token continuation requires its server handoff. */
  prefilled?: true;
  /** A stopped merge requires the captured source revisions. */
  mergeInstruction?: true;
  appendTo?: never;
  sourceNodeId?: never;
  genId?: string;
  expectedTextHash?: never;
}

export interface AppendNodeRequest extends CreateNodeRequestBase {
  parentId?: never;
  appendTo: string;
  sourceNodeId?: never;
  genId: string;
  expectedTextHash: string;
}

/** Copy an existing take into a new sibling, then apply a human edit. */
export interface CreateEditedTakeRequest extends CreateNodeRequestBase {
  parentId?: never;
  appendTo?: never;
  sourceNodeId: string;
  genId?: never;
  expectedTextHash: string;
}

export type CreateNodeRequest =
  | CreateChildNodeRequest
  | AppendNodeRequest
  | CreateEditedTakeRequest;

export interface EditNodeRequest {
  text?: string;
  instruction?: string;
  expectedTextHash: string;
}

export interface DeleteNodeRequest {
  expectedSubtreeCount: number;
}

export interface PruneUnusedTakesRequest {
  /** Opaque story revision captured with the preview; currently StoryPayload.updatedAt. */
  expectedStoryRevision: string;
  expectedTakeCount: number;
  expectedPartCount: number;
}

export interface TagRequest {
  name: string;
  status: TagStatus;
}

/** Wire body of POST /api/stories/:id/nodes/:nodeId/take-from-cut. */
export interface TakeFromCutRequest {
  offset: number;
  expected?: string;
}

/** Wire body of POST /api/stories/:id/nodes/:nodeId/paste-line. `nodeId` in
 *  the route is the paste target — the story part the copied line attaches
 *  below. `expectedLeafId` is the copied line's leaf id at copy time, so a
 *  paste against a line that changed shape since the copy is refused rather
 *  than silently pasting something else. */
export interface PasteStoryLineRequest {
  sourceNodeId: string;
  expectedLeafId: string;
  /** Older mutation receipts contain only the endpoints. */
  expectedLineFingerprint?: string;
}

/** A story line offered for paste is capped at this many story parts, the
 *  same order of magnitude as the whole-story import ceiling. */
export const MAX_STORY_LINE_COPY_PARTS = 5_000;

/** Where a rewrite's result lands. "in-place" replaces the highlighted text in
 *  the current take; "take" forks a sibling instead, the way a manual edit's
 *  fork key does. One term, one meaning each — never call the fork "new" or
 *  the splice "default" elsewhere, so a reader only has one name to learn. */
export const REWRITE_DESTINATIONS = ["in-place", "take"] as const;
export type RewriteDestination = (typeof REWRITE_DESTINATIONS)[number];

/** An absent or unrecognized destination means "in-place": a client older
 *  than this field must keep replacing in place, never start forking takes
 *  it never asked for. */
export function resolveRewriteDestination(value: unknown): RewriteDestination {
  return value === "take" ? "take" : "in-place";
}

/** Wire body of POST /api/stories/:id/nodes/:nodeId/rewrite. */
export interface RewriteRequest {
  start: number;
  end: number;
  instruction: string;
  /** The exact text currently at [start, end) — the server rejects stale selections. */
  expected: string;
  /** Identifies the streamed attempt that a later partial settle can commit. */
  attemptId?: string;
  /** Absent means "in-place" — see `resolveRewriteDestination`. */
  destination?: RewriteDestination;
}

/** The largest imported file any entry point will read before format-specific validation. */
export const MAX_IMPORT_BYTES = 20_000_000;

/** Canonical stored story and chapter title character limit (matching manifest schema maxLength). */
export const MAX_STORED_TITLE_CHARS = 4096;

/** Shared ceiling for JSON API bodies, measured as received UTF-8 bytes. */
export const MAX_JSON_BODY_BYTES = 1_000_000;

const factRequestBytesEncoder = new TextEncoder();

/** Exact UTF-8 size of the body `api.createFact` sends for a batch of Facts.
 * Not card-specific: a lorebook import sizes its request the same way. */
export function factImportRequestBytes(facts: readonly FactInput[]): number {
  return factRequestBytesEncoder.encode(JSON.stringify({ facts })).byteLength;
}

/** Graceful drain window before a hung backend is force-terminated. */
export const BACKEND_SHUTDOWN_GRACE_MS = 30_000;

export const PROVIDER_VALUES = [
  "dry-run",
  "openai-compatible",
  "text-completion",
  "anthropic"
] as const;
export type Provider = (typeof PROVIDER_VALUES)[number];

export interface ModelServerCheckResult {
  /** ready = usable endpoint; warning = server answered but rejected the probe;
   *  error = the request could not be made or no response arrived. */
  state: "ready" | "warning" | "error";
  message: string;
}

export interface GenerationSettings {
  provider: Provider;
  baseUrl: string;
  model: string;
  apiKeyEnv: string | null;
  /** Present only on serialized settings for the fixed subscription routes. */
  protocol?: SubscriptionProtocolV2;
  /** Absence means false. Persisted only by the format-2 basic editor. */
  allowInsecureHttp?: boolean;
  temperature: number | null;
  maxTokens: number;
  systemPrompt: string;
  /** The model's context window, for the usage meter. null = unknown, meter shows
   *  the estimate alone. Set by hand or by probing the backend. */
  contextWindow: number | null;
}
