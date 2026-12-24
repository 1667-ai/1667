import {
  MAX_FACT_TEXT_CHARS,
  type HumanEditAttribution,
  type Story,
  type StoryFact,
  type StoryNode
} from "../shared/types.js";
import {
  canonicalFactStates,
  factStatesTextWithinLimit,
  isFactEndState,
  isLegacyFactStateShape,
  validateFactStates
} from "../shared/fact-state.js";
import { MAX_FACT_NAME_CHARS, normalizeFactName } from "../shared/fact-name.js";
import { hasUnpairedSurrogate, unicodeScalarLength } from "../shared/unicode.js";
import { MAX_AUTHORS_NOTE_CHARS, storedAuthorsNoteDepth } from "../shared/authors-note.js";
import { MAX_AUTHOR_BRIEF_CHARS, storedAuthorBrief } from "../shared/author-brief.js";
import {
  DEFAULT_FACT_SCAN_PARTS,
  FactActivationError,
  factMetadataOverrides
} from "../shared/fact-metadata.js";
import { parseFactMetadata } from "../shared/fact-validation.js";
import { factTextWithinLimit } from "../shared/fact-limits.js";
import { activePath } from "../shared/story-tree.js";
import { countWords } from "../shared/story-text.js";
import {
  STORY_ASIDE_SCHEMA_VERSION,
  STORY_ASIDE_SESSION_SCHEMA_VERSION,
  STORY_FACT_CONSISTENCY_SCHEMA_VERSION,
  STORY_FACT_STATE_SCHEMA_VERSION,
  STORY_FORMAT,
  STORY_SCHEMA_VERSION,
  STORY_SUCCESSOR_SCHEMA_VERSION,
  StoryFormatError,
  optionalBannedStrings,
  optionalPhraseBias,
  parseManifest,
  parseManifestV7,
  parseManifestV9,
  parseManifestV11,
  parseManifestV13,
  parseManifestV15,
  serializeManifestContent,
  validateNodeAttribution,
  validateNodeImageAttachments,
  validateNodeRewrittenSpans,
  type ObjectHash,
  type StoredFactV1,
  type StoredFactV13,
  type StoredFactStateV1,
  type StoredNodeV1,
  type StoryManifestV5,
  type StoryManifestV7,
  type StoryManifestV9,
  type StoryManifestV11,
  type StoryManifestV13,
  type StoryManifestV15,
  type TextRevisionV1
} from "./story-format.js";
import { resolveAsideActivation } from "../shared/aside-release.js";
import {
  clearPendingAsideDocument,
  peekPendingAsideDocument
} from "./story-aside-pending.js";
import {
  clearPendingAsideSessionDocument,
  peekPendingAsideSessions
} from "./story-aside-pending.js";
import type { AsideSessionRef } from "../shared/aside-session-index.js";
import {
  effectiveAsideSessionAnchor,
  retainAsideSessionBucket
} from "./aside-session-store.js";
import { cloneAttribution, cloneGenerationRecordIds, cloneRewrittenSpans } from "./story-format-nodes.js";
import { createStoryReadCache, StoryObjectStore, type StoryReadCache } from "./story-objects.js";
import {
  attachStoredNodeText,
  hydrateStoredNodeText,
  isNodeTextHydrated,
  nodeRewriteId,
  nodeStubPreview,
  nodeStubTokens,
  nodeStubWords,
  reusableStoredRevisionId,
  reusableReasoningId,
  reusableTokenProbabilityId
} from "./story-node-text.js";
import { storePendingGenerationRecords } from "./story-node-generation-records.js";
import { takePendingTokenProbabilities } from "./story-node-token-probabilities.js";
import { takePendingReasoning } from "./story-node-reasoning.js";
import { reusableRevisionId, type StoryRevisionSnapshot } from "./story-snapshot.js";
import { setStoryAutonameId, storyAutonameId } from "./story-metadata.js";
import { boundedString } from "./story-wire-validation.js";
import { resolveImageInputActivation } from "../shared/image-input-release.js";
import { MAX_SESSION_REFS_PER_BUCKET } from "./story-v11-strict.js";

export interface DecodedStoryBundle {
  story: Story;
  /** Live view of the decode cache's hash-verified revisions: the same map
   * keeps growing while `hydrateStoryNodes` reads more of the committed
   * graph. Callers depend on that aliasing — the aggregate session adopts it
   * at prepare time so hydrated-late nodes stay verified — so it must not be
   * snapshotted into a copy. */
  liveRevisions: ReadonlyMap<ObjectHash, TextRevisionV1>;
  /** The decode's read cache. `hydrateStoryNodes` keeps adding to it, so a
   * caller that passes it to a later decode as `warm` passes every body this
   * Story read. */
  readCache: StoryReadCache;
}

interface StoryBundleState {
  objects: StoryObjectStore;
  cache: ReturnType<typeof createStoryReadCache>;
  nodesById: ReadonlyMap<string, StoryNode>;
  storedById: ReadonlyMap<string, StoredNodeV1>;
}

const storyBundles = new WeakMap<Story, StoryBundleState>();

/** Governs whether one `encodeStoryBundle` call writes a successor content
 *  payload. Image activation may produce V7; Aside activation may produce
 *  V9 (which also carries image attachments when present). Absent defaults
 *  to the release-wide switches. Read the returned manifest's
 *  `schemaVersion` instead of assuming it from what was passed in. */
export interface EncodeStoryBundleOptions {
  activation?: boolean;
  asideActivation?: boolean;
}

/** True once any take in `story` carries an Image Attachment. */
function storyHasImageAttachments(story: Story): boolean {
  return story.nodes.some((node) => node.imageAttachments !== undefined);
}

/** True once the story has an Aside field (hash or cleared null). */
function storyHasAsideField(story: Story): boolean {
  return story.asideDocumentId !== undefined;
}

function storyHasAsideSessions(story: Story): boolean {
  return (story.asideSessionRefs?.length ?? 0) > 0
    || (story.asideUnanchoredSessionRefs?.length ?? 0) > 0
    || peekPendingAsideSessions(story).size > 0;
}

/** A Fact can stay in the flat predecessor shape only for the exact lifted
 * legacy state: one text state, Fact-id identity, no Anchor or End marker,
 * and clocks copied from the Fact. Names are V13 metadata, so a set name also
 * requires the V13/V14 pair to prevent silent loss. */
function storyHasFactStateFeatures(story: Story): boolean {
  if (story.factConsistencyRunId !== undefined && story.factConsistencyRunId !== null) return true;
  return story.facts.some((fact) => {
    let name: string | undefined;
    try {
      name = normalizeFactName(fact.name, `Fact ${fact.id} name`);
    } catch (error) {
      throw new StoryFormatError(error instanceof Error ? error.message : String(error));
    }
    if (name !== undefined) return true;
    return !isLegacyFactStateShape(fact);
  });
}

export async function encodeStoryBundle(
  story: Story,
  objects: StoryObjectStore,
  reuseFrom?: StoryObjectStore,
  snapshot?: StoryRevisionSnapshot,
  options: EncodeStoryBundleOptions = {}
): Promise<StoryManifestV5 | StoryManifestV7 | StoryManifestV9 | StoryManifestV11 | StoryManifestV13 | StoryManifestV15> {
  const imageActivation = resolveImageInputActivation(options.activation) && storyHasImageAttachments(story);
  const hadAsideSessions = storyHasAsideSessions(story);
  const factStateActivation = storyHasFactStateFeatures(story);
  const asideActivation = resolveAsideActivation(options.asideActivation)
    && (storyHasAsideField(story) || hadAsideSessions);
  if (hadAsideSessions && !asideActivation) {
    throw new StoryFormatError("Aside session content requires the active Aside schema");
  }
  // Aside content is a superset of image content. Prefer V9 when needed.
  const useAside = asideActivation;
  const useImages = imageActivation || useAside;
  const activation = useImages;
  const authorsNote = story.authorsNote === undefined || story.authorsNote === ""
    ? undefined
    : boundedString(story.authorsNote, "story.authorsNote", MAX_AUTHORS_NOTE_CHARS);
  const authorsNoteDepth = storedAuthorsNoteDepth(authorsNote, story.authorsNoteDepth);
  const canonicalBrief = storedAuthorBrief(story.authorBrief);
  const authorBrief = canonicalBrief === undefined
    ? undefined
    : boundedString(canonicalBrief, "story.authorBrief", MAX_AUTHOR_BRIEF_CHARS);
  const phraseBias = optionalPhraseBias(story.phraseBias);
  const bannedStrings = optionalBannedStrings(story.bannedStrings);
  validateFactBodies(story.facts, story.nodes);
  for (const node of story.nodes) if (isNodeTextHydrated(node)) {
    validateNodeAttribution(node);
    validateNodeRewrittenSpans(node);
    validateNodeImageAttachments(node);
  }
  await objects.init();
  const revisionIds: Array<ObjectHash | undefined> = story.nodes.map((node) =>
    reusableStoredRevisionId(node) ?? reusableRevisionId(snapshot, node.id, node.text)
  );
  const missing = story.nodes
    .map((node, index) => ({ node, index }))
    .filter(({ index }) => revisionIds[index] === undefined);
  const stored = await objects.storeTexts(missing.map(({ node }) => node.text), reuseFrom);
  for (const [index, entry] of missing.entries()) revisionIds[entry.index] = stored[index]!;

  // A continuation can add one pending record. An Open Loom import can
  // add one per take. Consume each record once and reuse stored IDs.
  const tokenProbabilityIds: Array<ObjectHash | undefined> = [];
  for (const node of story.nodes) {
    const pending = takePendingTokenProbabilities(node);
    tokenProbabilityIds.push(
      pending === undefined
        ? reusableTokenProbabilityId(node)
        : await objects.storeTokenProbabilities(pending, reuseFrom)
    );
  }

  // Every id already in node.generationRecordIds is durable — either read
  // back from the manifest this Story decoded from, or appended synchronously
  // by appendPendingGenerationRecord when this process minted it — so the
  // array itself needs no reuse lookup the way a node's single revisionId
  // does. Only hashes this commit just minted still need their bytes
  // written — every one of them, in append order, since a node can carry
  // more than one pending record. storePendingGenerationRecords only drops a
  // record from the side table once its own write settles, so a transient
  // failure here (including one that lands after some records in this same
  // loop already wrote) leaves every unwritten record queued for the next
  // encode of this same Story object, instead of losing the only in-memory
  // copy of its bytes. A fully drained node's queue still clears, so a later
  // unrelated encode never stores any of its records twice.
  for (const node of story.nodes) {
    await storePendingGenerationRecords(node, (pending) => objects.storeGenerationRecord(pending, reuseFrom));
  }

  // Same reasoning as the token-probabilities loop above: at most one node
  // per encode ever carries a pending reasoning record, so a plain
  // sequential pass costs nothing extra.
  const reasoningIds: Array<ObjectHash | undefined> = [];
  for (const node of story.nodes) {
    const pending = takePendingReasoning(node);
    reasoningIds.push(
      pending === undefined
        ? reusableReasoningId(node)
        : await objects.storeReasoning(pending, reuseFrom)
    );
  }

  const nodes: StoredNodeV1[] = story.nodes.map((node, index) => ({
    id: node.id,
    parentId: node.parentId,
    instruction: node.instruction,
    ...(node.mergeInstruction && { mergeInstruction: true as const }),
    model: node.model,
    createdAt: node.createdAt,
    preview: nodeStubPreview(node),
    words: nodeStubWords(node),
    tokens: nodeStubTokens(node),
    ...(node.updatedAt === undefined ? {} : { updatedAt: node.updatedAt }),
    ...(node.genId === undefined ? {} : { genId: node.genId }),
    ...(nodeRewriteId(node) === undefined ? {} : { rewriteId: nodeRewriteId(node) }),
    ...(node.role === undefined ? {} : { role: node.role }),
    ...(node.chapterBreakId === undefined ? {} : { chapterBreakId: node.chapterBreakId }),
    ...(node.coveredExtent === undefined ? {} : { coveredExtent: { ...node.coveredExtent } }),
    ...(node.madeAt === undefined ? {} : { madeAt: node.madeAt }),
    ...(node.editedByUser === undefined ? {} : { editedByUser: node.editedByUser }),
    ...(node.human === undefined ? {} : { human: node.human }),
    revisionId: requireEncodedRevision(revisionIds[index], node.id),
    ...(tokenProbabilityIds[index] === undefined ? {} : { tokenProbabilityId: tokenProbabilityIds[index] }),
    ...(cloneGenerationRecordIds(node.generationRecordIds) === undefined
      ? {}
      : { generationRecordIds: cloneGenerationRecordIds(node.generationRecordIds) }),
    ...(reasoningIds[index] === undefined ? {} : { reasoningId: reasoningIds[index] }),
    // The successor schema carries this field; the current schema does not
    // yet know it exists. An inactive release therefore omits it rather than
    // writing a document the previous stable executable cannot open, even if
    // a node happens to carry one already.
    ...(activation && node.imageAttachments !== undefined
      ? { imageAttachments: node.imageAttachments.map((attachment) => ({ ...attachment })) }
      : {}),
    ...(node.attribution === undefined ? {} : { attribution: cloneAttribution(node.attribution) }),
    ...(node.rewrittenSpans === undefined ? {} : { rewrittenSpans: cloneRewrittenSpans(node.rewrittenSpans) }),
    activeChildId: node.activeChildId
  }));
  // Aside document: one pending write per successful askAside. A clear sets
  // asideDocumentId to null with no pending bytes. Keep the computed id local:
  // serialization must not mutate the Story domain object.
  let asideDocumentId = story.asideDocumentId ?? null;
  const pendingAside = peekPendingAsideDocument(story);
  if (pendingAside !== undefined) {
    const storedAsideDocumentId = await objects.storeAsideDocument(pendingAside, reuseFrom);
    if (asideDocumentId !== null && asideDocumentId !== storedAsideDocumentId) {
      throw new StoryFormatError("Aside document id does not match its content");
    }
    // The side table is the only in-memory copy of these bytes. Consume it
    // only after its content-addressed object is safely stored and verified.
    clearPendingAsideDocument(story);
    asideDocumentId = storedAsideDocumentId;
  }

  // Provider effects stage each v2 ref with its document. Consume that pair
  // as one unit so the successor manifest cannot point at unrelated bytes.
  const pendingAsideSessions = peekPendingAsideSessions(story);
  const liveTakeIds = new Set(story.nodes.map((node) => node.id));
  let unanchoredRefCount = story.asideUnanchoredSessionRefs?.length ?? 0;
  const asideSessionRefs: AsideSessionRef[] = [
    ...(story.asideSessionRefs ?? []).map((ref) => {
      const pruned = ref.anchor !== null && !liveTakeIds.has(ref.anchor.takeId);
      const keepInAnchoredBucket = pruned
        && unanchoredRefCount >= MAX_SESSION_REFS_PER_BUCKET;
      if (pruned && !keepInAnchoredBucket) unanchoredRefCount += 1;
      return {
        id: ref.id,
        documentId: ref.documentId,
        anchor: pruned && !keepInAnchoredBucket
          ? null
          : ref.anchor === null ? null : { ...ref.anchor },
        ...(ref.sourceAsideDocumentId === undefined
          ? {}
          : { sourceAsideDocumentId: ref.sourceAsideDocumentId }),
        ...(ref.originAnchor !== undefined
          ? { originAnchor: ref.originAnchor === null ? null : { ...ref.originAnchor } }
          : pruned && !keepInAnchoredBucket
            ? { originAnchor: { ...ref.anchor } }
            : {}),
        turnCount: ref.turnCount
      };
    }),
    ...(story.asideUnanchoredSessionRefs ?? []).map((ref) => ({
      id: ref.id,
      documentId: ref.documentId,
      anchor: null,
      ...(ref.sourceAsideDocumentId === undefined
        ? {}
        : { sourceAsideDocumentId: ref.sourceAsideDocumentId }),
      ...(ref.originAnchor === undefined
        ? {}
        : { originAnchor: ref.originAnchor === null ? null : { ...ref.originAnchor } }),
      turnCount: ref.turnCount
    }))
  ];
  let anchoredRefCount = asideSessionRefs.filter((ref) => ref.anchor !== null).length;
  unanchoredRefCount = asideSessionRefs.length - anchoredRefCount;
  const storedAsideSessionIds: string[] = [];
  if (pendingAsideSessions.size > 0) {
    const byId = new Map(asideSessionRefs.map((ref) => [ref.id, ref] as const));
    for (const [sessionId, pending] of pendingAsideSessions) {
      const { ref, document } = pending;
      if (ref.id !== sessionId) {
        throw new StoryFormatError("Pending Aside session id does not match its ref");
      }
      const documentId = await objects.storeAsideSessionDocument(document, reuseFrom);
      if (documentId !== ref.documentId) {
        throw new StoryFormatError("Pending Aside session ref does not match its content");
      }
      const old = byId.get(sessionId);
      const requestedAnchor = ref.anchor === null ? null : { ...ref.anchor };
      const oldAnchor = old === undefined
        ? undefined
        : effectiveAsideSessionAnchor(story, old);
      const canAnchor = requestedAnchor !== null
        && liveTakeIds.has(requestedAnchor.takeId)
        && (old === undefined || oldAnchor !== null);
      const nextAnchor = canAnchor ? requestedAnchor : null;
      const originAnchor = nextAnchor === null
        ? ref.originAnchor !== undefined
          ? ref.originAnchor
          : old?.originAnchor !== undefined
            ? old.originAnchor
            : old === undefined && requestedAnchor !== null
              ? requestedAnchor
              : old?.anchor !== null && old?.anchor !== undefined && requestedAnchor !== null
                ? requestedAnchor
                : undefined
        : undefined;
      const next: AsideSessionRef = {
        id: ref.id,
        documentId: ref.documentId,
        anchor: nextAnchor,
        ...(ref.sourceAsideDocumentId === undefined
          ? old?.sourceAsideDocumentId === undefined
            ? {}
            : { sourceAsideDocumentId: old.sourceAsideDocumentId }
          : { sourceAsideDocumentId: ref.sourceAsideDocumentId }),
        ...(originAnchor === undefined
          ? {}
          : { originAnchor: originAnchor === null ? null : { ...originAnchor } }),
        turnCount: ref.turnCount
      };
      const placed = retainAsideSessionBucket(
        next,
        old,
        old === undefined ? undefined : old.anchor === null ? "unanchored" : "anchored",
        anchoredRefCount,
        unanchoredRefCount
      );
      if (old === undefined) {
        asideSessionRefs.push(placed);
        if (placed.anchor === null) unanchoredRefCount += 1;
        else anchoredRefCount += 1;
      } else {
        const index = asideSessionRefs.indexOf(old);
        asideSessionRefs[index] = placed;
        if ((old.anchor === null) !== (placed.anchor === null)) {
          if (placed.anchor === null) {
            anchoredRefCount -= 1;
            unanchoredRefCount += 1;
          } else {
            anchoredRefCount += 1;
            unanchoredRefCount -= 1;
          }
        }
      }
      storedAsideSessionIds.push(sessionId);
      byId.set(sessionId, placed);
    }
  }
  const anchoredAsideSessionRefs = asideSessionRefs.filter((ref) => ref.anchor !== null);
  const unanchoredAsideSessionRefs = asideSessionRefs.filter((ref) => ref.anchor === null);

  const factStates = story.facts.map((fact) => canonicalFactStates(fact));
  const factTexts = factStates.flatMap((states) => states.flatMap((state) =>
    isFactEndState(state) ? [] : [state.text]
  ));
  const factRevisionIds = await objects.storeTexts(factTexts, reuseFrom);
  let factRevisionCursor = 0;
  const nextFactRevision = (label: string): ObjectHash => {
    const revisionId = factRevisionIds[factRevisionCursor++];
    if (revisionId === undefined) throw new StoryFormatError(`Missing encoded revision for ${label}`);
    return revisionId;
  };
  const encodeLegacyFacts = (): StoredFactV1[] => story.facts.map((fact) =>
    storedLegacyFact(fact, nextFactRevision(`Fact: ${fact.id}`))
  );
  const encodeFactStateFacts = (): StoredFactV13[] => story.facts.map((fact, factIndex) => {
    const states = factStates[factIndex]!;
    const metadata = storedFactMetadata(fact);
    const storedStates: StoredFactStateV1[] = states.map((state) => {
      if (isFactEndState(state)) {
        return {
          id: state.id,
          ...(state.anchorPartId === undefined ? {} : { anchorPartId: state.anchorPartId }),
          ends: true,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt
        };
      }
      return {
        id: state.id,
        ...(state.anchorPartId === undefined ? {} : { anchorPartId: state.anchorPartId }),
        revisionId: nextFactRevision(`Fact State: ${state.id}`),
        createdAt: state.createdAt,
        updatedAt: state.updatedAt
      };
    });
    const name = normalizeFactName(fact.name, `Fact ${fact.id} name`);
    return {
      ...metadata,
      ...(name === undefined ? {} : { name }),
      states: storedStates
    };
  });
  // Typed explicitly (schemaVersion omitted, since only the two branches
  // below know which literal to stamp): a bare object literal here would let
  // TypeScript widen `format` to `string`, and the two returns below would
  // then reject it as "not `1667-story`" even though the runtime value is
  // exactly right.
  const manifestPrefix = {
    format: STORY_FORMAT as typeof STORY_FORMAT,
    id: story.id,
    title: story.title,
    createdAt: story.createdAt,
    updatedAt: story.updatedAt,
    ...(story.origin === undefined ? {} : { origin: { ...story.origin } }),
    ...(authorsNote === undefined ? {} : { authorsNote }),
    ...(authorsNoteDepth === undefined ? {} : { authorsNoteDepth }),
    ...(authorBrief === undefined ? {} : { authorBrief }),
    ...(story.advisorDescriptions === undefined ? {} : { advisorDescriptions: story.advisorDescriptions }),
    ...(phraseBias === undefined || phraseBias.length === 0 ? {} : { phraseBias }),
    ...(bannedStrings === undefined || bannedStrings.length === 0 ? {} : { bannedStrings }),
    ...(storyAutonameId(story) === undefined ? {} : { autonameId: storyAutonameId(story) }),
    ...(story.firstChapterTitle === undefined || story.firstChapterTitle === ""
      ? {}
      : { firstChapterTitle: story.firstChapterTitle }),
    ...(story.factsBudgetTokens === undefined ? {} : { factsBudgetTokens: story.factsBudgetTokens }),
    activeWordCount: activePath(story).reduce((sum, node) => sum + nodeStubWords(node), 0),
    nodes
  };
  const manifestTail = {
    activeRootId: story.activeRootId,
    // In memory a tag has `status`; on disk the key is `label`. See StoredTagV1.
    bookmarks: story.tags.map((tag) => ({
      nodeId: tag.nodeId,
      name: tag.name,
      label: tag.status,
      color: tag.color,
      createdAt: tag.createdAt
    })),
    recentNodeIds: [...story.recentNodeIds],
    chapterBreaks: story.chapterBreaks.map((chapterBreak) => ({ ...chapterBreak }))
  };
  if (factStateActivation) {
    const facts = encodeFactStateFacts();
    if (story.factConsistencyRunId !== undefined && story.factConsistencyRunId !== null) {
      const manifest: StoryManifestV15 = {
        ...manifestPrefix,
        facts,
        ...manifestTail,
        schemaVersion: STORY_FACT_CONSISTENCY_SCHEMA_VERSION,
        asideDocumentId,
        asideSessionRefs: anchoredAsideSessionRefs,
        asideUnanchoredSessionRefs: unanchoredAsideSessionRefs,
        factConsistencyRunId: story.factConsistencyRunId
      };
      const parsed = parseManifestV15(serializeManifestContent(manifest), story.id);
      for (const sessionId of storedAsideSessionIds) clearPendingAsideSessionDocument(story, sessionId);
      return parsed;
    }
    const manifest: StoryManifestV13 = {
      ...manifestPrefix,
      facts,
      ...manifestTail,
      schemaVersion: STORY_FACT_STATE_SCHEMA_VERSION,
      // V13 extends the V11 content envelope. Null and empty buckets preserve
      // the exact meaning of a story that never used Aside. The state feature
      // itself is what upgrades the content/envelope pair.
      asideDocumentId,
      asideSessionRefs: anchoredAsideSessionRefs,
      asideUnanchoredSessionRefs: unanchoredAsideSessionRefs
    };
    const parsed = parseManifestV13(serializeManifestContent(manifest), story.id);
    for (const sessionId of storedAsideSessionIds) clearPendingAsideSessionDocument(story, sessionId);
    return parsed;
  }
  const facts = encodeLegacyFacts();
  const manifestCommon = {
    ...manifestPrefix,
    facts,
    ...manifestTail
  };
  if (useAside) {
    if (hadAsideSessions) {
      const manifest: StoryManifestV11 = {
        ...manifestCommon,
        schemaVersion: STORY_ASIDE_SESSION_SCHEMA_VERSION,
        asideDocumentId,
        asideSessionRefs: anchoredAsideSessionRefs,
        asideUnanchoredSessionRefs: unanchoredAsideSessionRefs
      };
      const parsed = parseManifestV11(serializeManifestContent(manifest), story.id);
      for (const sessionId of storedAsideSessionIds) clearPendingAsideSessionDocument(story, sessionId);
      return parsed;
    }
    const manifest: StoryManifestV9 = {
      ...manifestCommon,
      schemaVersion: STORY_ASIDE_SCHEMA_VERSION,
      asideDocumentId
    };
    return parseManifestV9(serializeManifestContent(manifest), story.id);
  }
  if (activation) {
    const manifest: StoryManifestV7 = {
      ...manifestCommon,
      schemaVersion: STORY_SUCCESSOR_SCHEMA_VERSION
    };
    return parseManifestV7(serializeManifestContent(manifest), story.id);
  }
  const manifest: StoryManifestV5 = {
    ...manifestCommon,
    schemaVersion: STORY_SCHEMA_VERSION
  };
  return parseManifest(serializeManifestContent(manifest), story.id);
}

export async function decodeStoryBundle(
  manifest: StoryManifestV5 | StoryManifestV7 | StoryManifestV9 | StoryManifestV11 | StoryManifestV13 | StoryManifestV15,
  bundleDir: string,
  options: { activeOnly?: boolean; warm?: StoryReadCache | null } = {}
): Promise<DecodedStoryBundle> {
  const objects = new StoryObjectStore(bundleDir);
  const cache = createStoryReadCache(options.warm ?? null);
  const hasStoredStubs = manifest.nodes.every(
    (node) => node.preview !== undefined && node.words !== undefined && node.tokens !== undefined
  );
  const wanted = options.activeOnly === true && hasStoredStubs
    ? new Set([
        ...activePath(manifest).map((node) => node.id),
        ...manifest.nodes.filter((node) => node.chapterBreakId !== undefined).map((node) => node.id)
      ])
    : new Set(manifest.nodes.map((node) => node.id));
  const storedToRead = manifest.nodes.filter((node) => wanted.has(node.id));
  const revisionNodes = storedToRead.filter((node) => node.syntheticEmpty !== true);
  const factRevisionIds = manifest.facts.flatMap((fact) => "states" in fact
    ? fact.states.flatMap((state) => state.revisionId === undefined ? [] : [state.revisionId])
    : [fact.revisionId]);
  const texts = await objects.readTexts([
    ...revisionNodes.map((node) => node.revisionId),
    ...factRevisionIds
  ], cache);
  const textById = new Map(revisionNodes.map((stored, index) => [stored.id, texts[index]!] as const));
  const nodes: StoryNode[] = manifest.nodes.map((stored) => {
    const text = stored.syntheticEmpty === true ? "" : textById.get(stored.id) ?? null;
    const node: StoryNode = {
      id: stored.id,
      parentId: stored.parentId,
      instruction: stored.instruction,
      ...(stored.mergeInstruction && { mergeInstruction: true as const }),
      text: text ?? "",
      model: stored.model,
      createdAt: stored.createdAt,
      ...(stored.updatedAt === undefined ? {} : { updatedAt: stored.updatedAt }),
      ...(stored.attribution === undefined ? {} : { attribution: cloneAttribution(stored.attribution) }),
      ...(stored.rewrittenSpans === undefined ? {} : { rewrittenSpans: cloneRewrittenSpans(stored.rewrittenSpans) }),
      ...(stored.human === undefined ? {} : { human: stored.human }),
      ...(stored.genId === undefined ? {} : { genId: stored.genId }),
      ...(stored.role === undefined ? {} : { role: stored.role }),
      ...(stored.chapterBreakId === undefined ? {} : { chapterBreakId: stored.chapterBreakId }),
      ...(stored.coveredExtent === undefined ? {} : { coveredExtent: { ...stored.coveredExtent } }),
      ...(stored.madeAt === undefined ? {} : { madeAt: stored.madeAt }),
      ...(stored.editedByUser === undefined ? {} : { editedByUser: stored.editedByUser }),
      // Presence only — the record itself is fetched on demand, never loaded
      // with the story. See shared/token-probabilities.ts.
      ...(stored.tokenProbabilityId === undefined ? {} : { tokenProbabilities: true as const }),
      // The ordered id list itself, not a presence flag — the reader fetches
      // one Generation Record at a time by id. See shared/generation-record.ts.
      ...(cloneGenerationRecordIds(stored.generationRecordIds) === undefined
        ? {}
        : { generationRecordIds: cloneGenerationRecordIds(stored.generationRecordIds) }),
      // Presence only, mirroring tokenProbabilities above. See
      // shared/reasoning.ts.
      ...(stored.reasoningId === undefined ? {} : { reasoning: true as const }),
      // Unlike the two presence flags above, the full ordered list travels
      // with the take. See the field comment on StoryNode.imageAttachments.
      ...(stored.imageAttachments === undefined
        ? {}
        : { imageAttachments: stored.imageAttachments.map((attachment) => ({ ...attachment })) }),
      activeChildId: stored.activeChildId
    };
    attachStoredNodeText(node, stored, text);
    if (text !== null) {
      validateNodeAttribution(node);
      validateNodeRewrittenSpans(node);
      validateNodeImageAttachments(node);
    }
    return node;
  });
  let cursor = revisionNodes.length;
  const facts: StoryFact[] = manifest.facts.map((stored) => {
    const metadata = {
      id: stored.id,
      ...( "name" in stored && stored.name !== undefined ? { name: stored.name } : {}),
      tag: stored.tag,
      activation: stored.activation ?? "always",
      keys: stored.keys === undefined ? [] : [...stored.keys],
      ...factMetadataOverrides({
        secondaryKeys: stored.secondaryKeys ?? [],
        secondaryMode: stored.secondaryMode ?? "and",
        scanDepth: stored.scanDepth ?? DEFAULT_FACT_SCAN_PARTS,
        recursion: stored.recursion ?? "on",
        priority: stored.priority ?? "normal"
      }),
      ...(stored.budgetTokens === undefined ? {} : { budgetTokens: stored.budgetTokens }),
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
      ...(stored.sourcePartId === undefined ? {} : { sourcePartId: stored.sourcePartId })
    };
    if (!("states" in stored)) {
      const text = texts[cursor++]!;
      const state = { id: stored.id, text, createdAt: stored.createdAt, updatedAt: stored.updatedAt };
      return { ...metadata, states: [state] };
    }
    const states = stored.states.map((state) => {
      if (state.ends === true) {
        return {
          id: state.id,
          ...(state.anchorPartId === undefined ? {} : { anchorPartId: state.anchorPartId }),
          ends: true as const,
          createdAt: state.createdAt,
          updatedAt: state.updatedAt
        };
      }
      const text = texts[cursor++]!;
      return {
        id: state.id,
        ...(state.anchorPartId === undefined ? {} : { anchorPartId: state.anchorPartId }),
        text,
        createdAt: state.createdAt,
        updatedAt: state.updatedAt
      };
    });
    return { ...metadata, states };
  });
  validateFactBodies(facts, nodes);
  const story: Story = {
    id: manifest.id,
    title: manifest.title,
    createdAt: manifest.createdAt,
    updatedAt: manifest.updatedAt,
    ...(manifest.origin === undefined ? {} : { origin: { ...manifest.origin } }),
    ...(manifest.authorsNote === undefined || manifest.authorsNote === ""
      ? {}
      : { authorsNote: manifest.authorsNote }),
    ...(storedAuthorsNoteDepth(manifest.authorsNote, manifest.authorsNoteDepth) === undefined
      ? {}
      : { authorsNoteDepth: manifest.authorsNoteDepth }),
    ...(storedAuthorBrief(manifest.authorBrief) === undefined
      ? {}
      : { authorBrief: manifest.authorBrief }),
    ...(manifest.advisorDescriptions === undefined ? {} : { advisorDescriptions: manifest.advisorDescriptions }),
    ...(manifest.phraseBias === undefined || manifest.phraseBias.length === 0
      ? {}
      : { phraseBias: manifest.phraseBias.map((entry) => ({ ...entry })) }),
    ...(manifest.bannedStrings === undefined || manifest.bannedStrings.length === 0
      ? {}
      : { bannedStrings: [...manifest.bannedStrings] }),
    ...(manifest.firstChapterTitle === undefined
      ? {}
      : { firstChapterTitle: manifest.firstChapterTitle }),
    ...(manifest.factsBudgetTokens === undefined
      ? {}
      : { factsBudgetTokens: manifest.factsBudgetTokens }),
    ...("asideDocumentId" in manifest
      ? { asideDocumentId: manifest.asideDocumentId }
      : {}),
    ...( "factConsistencyRunId" in manifest
      ? { factConsistencyRunId: manifest.factConsistencyRunId }
      : {}),
    ...( "asideSessionRefs" in manifest
      ? {
          asideSessionRefs: manifest.asideSessionRefs.map((ref) => ({
            id: ref.id,
            documentId: ref.documentId,
            anchor: ref.anchor === null ? null : { ...ref.anchor },
            ...(ref.sourceAsideDocumentId === undefined
              ? {}
              : { sourceAsideDocumentId: ref.sourceAsideDocumentId }),
            ...(ref.originAnchor === undefined
              ? {}
              : { originAnchor: ref.originAnchor === null ? null : { ...ref.originAnchor } }),
            turnCount: ref.turnCount
          })),
          asideUnanchoredSessionRefs: manifest.asideUnanchoredSessionRefs.map((ref) => ({
            id: ref.id,
            documentId: ref.documentId,
            anchor: null,
            ...(ref.sourceAsideDocumentId === undefined
              ? {}
              : { sourceAsideDocumentId: ref.sourceAsideDocumentId }),
            ...(ref.originAnchor === undefined
              ? {}
              : { originAnchor: ref.originAnchor === null ? null : { ...ref.originAnchor } }),
            turnCount: ref.turnCount
          }))
        }
      : {}),
    nodes,
    activeRootId: manifest.activeRootId,
    tags: manifest.bookmarks.map((stored) => ({
      nodeId: stored.nodeId,
      name: stored.name,
      status: stored.label,
      color: stored.color,
      createdAt: stored.createdAt
    })),
    recentNodeIds: [...manifest.recentNodeIds],
    facts,
    chapterBreaks: manifest.chapterBreaks.map((chapterBreak) => ({ ...chapterBreak }))
  };
  setStoryAutonameId(story, manifest.autonameId);
  storyBundles.set(story, {
    objects,
    cache,
    nodesById: new Map(nodes.map((node) => [node.id, node] as const)),
    storedById: new Map(manifest.nodes.map((node) => [node.id, node] as const))
  });
  return { story, liveRevisions: cache.revisions, readCache: cache };
}

/** A scan can visit every line. Use a temporary revision cache for this
 * group so the story does not retain the text of every inactive take. */
export async function readStoryScanTexts(
  story: Story, nodes: readonly StoryNode[], limit: number
): Promise<(string | null)[]> {
  const bundle = storyBundles.get(story);
  const local = (node: StoryNode) => node.text.length > limit ? null : node.text;
  if (!bundle) return nodes.map(local);
  const revisions = nodes.filter(node => !isNodeTextHydrated(node)).map(node => {
    const stored = bundle.storedById.get(node.id);
    if (!stored) throw new StoryFormatError(`Unknown stored node: ${node.id}`);
    return stored.revisionId;
  });
  const texts = await bundle.objects.readTextsWithinLimit(revisions, limit);
  let index = 0;
  return nodes.map(node => isNodeTextHydrated(node) ? local(node) : texts[index++]!);
}

export async function hydrateStoryNodes(story: Story, nodeIds: readonly string[]): Promise<void> {
  const bundle = storyBundles.get(story);
  if (bundle === undefined) return;
  const targets: Array<{ node: StoryNode; stored: StoredNodeV1 }> = [];
  for (const id of new Set(nodeIds)) {
    const node = bundle.nodesById.get(id) ?? story.nodes.find((candidate) => candidate.id === id);
    if (node === undefined) throw new StoryFormatError(`Unknown story node: ${id}`);
    if (isNodeTextHydrated(node)) continue;
    const stored = bundle.storedById.get(id);
    if (stored === undefined) throw new StoryFormatError(`Unknown stored node: ${id}`);
    targets.push({ node, stored });
  }
  const texts = await bundle.objects.readTexts(targets.map(({ stored }) => stored.revisionId), bundle.cache);
  for (const [index, { node }] of targets.entries()) {
    hydrateStoredNodeText(node, texts[index]!);
    validateNodeAttribution(node);
    validateNodeRewrittenSpans(node);
  }
}

export { countWords } from "../shared/story-text.js";

function storedFactMetadata(fact: StoryFact): Omit<StoredFactV1, "revisionId"> {
  return {
    id: fact.id,
    tag: fact.tag,
    ...(fact.activation === "always" ? {} : { activation: fact.activation }),
    ...(fact.keys.length === 0 ? {} : { keys: [...fact.keys] }),
    ...factMetadataOverrides({
      secondaryKeys: fact.secondaryKeys ?? [],
      secondaryMode: fact.secondaryMode ?? "and",
      scanDepth: fact.scanDepth ?? DEFAULT_FACT_SCAN_PARTS,
      recursion: fact.recursion ?? "on",
      priority: fact.priority ?? "normal"
    }),
    ...(fact.budgetTokens === undefined ? {} : { budgetTokens: fact.budgetTokens }),
    createdAt: fact.createdAt,
    updatedAt: fact.updatedAt,
    ...(fact.sourcePartId === undefined ? {} : { sourcePartId: fact.sourcePartId })
  };
}

/** Keep the predecessor Fact key order and shape byte-stable. This mirrors the
 * historical flat encoder; only an exact legacy-lowerable state may use it. */
function storedLegacyFact(fact: StoryFact, revisionId: ObjectHash): StoredFactV1 {
  return {
    id: fact.id,
    tag: fact.tag,
    ...(fact.activation === "always" ? {} : { activation: fact.activation }),
    ...(fact.keys.length === 0 ? {} : { keys: [...fact.keys] }),
    ...factMetadataOverrides({
      secondaryKeys: fact.secondaryKeys ?? [],
      secondaryMode: fact.secondaryMode ?? "and",
      scanDepth: fact.scanDepth ?? DEFAULT_FACT_SCAN_PARTS,
      recursion: fact.recursion ?? "on",
      priority: fact.priority ?? "normal"
    }),
    ...(fact.budgetTokens === undefined ? {} : { budgetTokens: fact.budgetTokens }),
    revisionId,
    createdAt: fact.createdAt,
    updatedAt: fact.updatedAt,
    ...(fact.sourcePartId === undefined ? {} : { sourcePartId: fact.sourcePartId })
  };
}

function requireEncodedRevision(value: ObjectHash | undefined, nodeId: string): ObjectHash {
  if (value === undefined) throw new StoryFormatError(`Missing encoded revision for node: ${nodeId}`);
  return value;
}

function validateFactBodies(facts: readonly StoryFact[], nodes: readonly StoryNode[]): void {
  const anchors = new Set(
    nodes
      .filter((node) => node.role !== "summary" && node.chapterBreakId === undefined)
      .map((node) => node.id)
  );
  const stateIds = new Set<string>();
  for (const fact of facts) {
    try {
      parseFactMetadata(fact, `Fact ${fact.id}`);
    } catch (error) {
      if (error instanceof FactActivationError) throw new StoryFormatError(error.message);
      throw error;
    }
    const states = canonicalFactStates(fact);
    if (states.length === 0) throw new StoryFormatError(`Fact ${fact.id} must contain at least one state`);
    try {
      validateFactStates(states, `Fact ${fact.id} states`);
    } catch (error) {
      throw new StoryFormatError(error instanceof Error ? error.message : String(error));
    }
    for (const state of states) {
      if (stateIds.has(state.id)) {
        throw new StoryFormatError(`Duplicate fact state id: ${state.id}`);
      }
      stateIds.add(state.id);
      if (state.anchorPartId !== undefined && !anchors.has(state.anchorPartId)) {
        throw new StoryFormatError(`Fact state anchor references unknown or summary part: ${state.anchorPartId}`);
      }
      if (isFactEndState(state)) continue;
      if (typeof state.text !== "string") {
        throw new StoryFormatError(`Fact State ${state.id} text must be a string`);
      }
      if (hasUnpairedSurrogate(state.text)) {
        throw new StoryFormatError(`Fact State ${state.id} text contains an unpaired Unicode surrogate`);
      }
      if (state.text.trim().length === 0) {
        throw new StoryFormatError(`Fact State ${state.id} text must not be empty`);
      }
      if (!factTextWithinLimit(state.text)) {
        throw new StoryFormatError(
          `Fact State ${state.id} exceeds the ${MAX_FACT_TEXT_CHARS.toLocaleString()}-character limit`
        );
      }
    }
    if (!factStatesTextWithinLimit(states)) {
      throw new StoryFormatError(
        `Fact ${fact.id} exceeds the aggregate ${MAX_FACT_TEXT_CHARS.toLocaleString()}-character limit`
      );
    }
    const normalizedName = normalizeFactName(fact.name, `Fact ${fact.id} name`);
    if (normalizedName !== undefined && unicodeScalarLength(normalizedName, MAX_FACT_NAME_CHARS + 1) > MAX_FACT_NAME_CHARS) {
      throw new StoryFormatError(`Fact ${fact.id} name exceeds the ${MAX_FACT_NAME_CHARS.toLocaleString()}-character limit`);
    }
  }
}
