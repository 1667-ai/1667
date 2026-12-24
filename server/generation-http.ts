import { generateAdvisorContinuations, type PreparedContinuation } from "./advisor-continuations.js";
import { randomUUID } from "node:crypto";
import { activeImageAttachments, renderPromptPlan } from "../shared/prompt-plan.js";
import { resolveAuthorBrief } from "../shared/author-brief.js";
import { rewriteStreamDigest } from "../shared/rewrite-partial-contract.js";
import {
  GenerationResultError,
  GenerationStoppedError,
  ServiceError as HttpError,
  timeoutProvenanceOf
} from "./errors.js";
import {
  countWordsForTarget,
  maximumPartialRewriteRecordRetainedBytes,
  rewriteReplacement,
  wordBand,
  type PartialRewriteStash
} from "./rewrite-partial.js";
import { hasDefinedProperty, optionalString, requireString } from "./validation.js";
import { autonamePrompt, GeneratedTitleError, MAX_STORY_CONTEXT_CHARS, normalizeGeneratedTitle } from "./autoname.js";
import {
  activeHumanAttribution,
  attributionAfterReplacement,
  rewrittenSpansAfterReplacement
} from "../shared/human-edit.js";
import {
  streamCompletion,
  type GenerationRecordCollector,
  type ProviderSecretsCollector,
  type TokenProbabilityCollector
} from "./providers.js";
import {
  continuationRecordEntries,
  foldContinuationAuthorsNote,
  promptEntriesInline
} from "./generation-record-prompt.js";
import { finalizeRequiredGenerationRecord } from "./generation-record-finalize.js";
import { captureGenerationRecordHandoff } from "./generation-record-handoff.js";
import {
  lowerPromptForProvider,
  providerFoldsAuthorsNote
} from "./provider-request-body.js";
import { reasoningCapture, reasoningSafeToStore } from "./reasoning-capture.js";
import { storySamplingBias } from "./sampling-phrase-bias.js";
import { AnchoredOutputFilter, phraseRewritePlan, rewritePlan, supportsAssistantPrefill } from "./generation-prompts.js";
import { assembleContinuation } from "./continuation-assembly.js";
import { continuationReservation, fitContinuationHistory } from "../shared/continuation-memory.js";
import { admitFactsIntoPrompt, assertImageContextAdmitted, type GenerationAdmissionRegistry } from "./generation-admission.js";
import {
  operationGuidanceContext,
  resolveContinueRequestDirection
} from "../shared/writing-prompt-runtime.js";
import { DEFAULT_WRITING_PROMPT_SETTINGS } from "../shared/settings-v5-writing.js";
import type { FactBudgetDrop } from "../shared/fact-budget.js";
import type { LoadedGenerationSettings, SettingsStore } from "./settings.js";
import type { ProviderStoryRuntime } from "./story-mutation-runtime.js";
import { activeProseFingerprint, hasCommittedGeneration, requireNode } from "./story-nodes.js";
import {
  continuationImageCapability,
  loadActiveImageBytes,
  resolveContinueStoryImages,
  type ImageAttachmentStore
} from "./generation-image-attachments.js";
import { SYNTHESIS_DIRECTION } from "../shared/take-merge.js";
import { mergeFactScanText } from "../shared/fact-scan.js";
import { addMergeSources, loadTakePair, mergeDirection, mergeRecordEntries, parseTakeMerge } from "./take-merge.js";
import { parseAdvisorDirections, parseWorkerContinueImages } from "./worker-continue-target.js";
import { inlinePrefill, prepareTokenContinuation, type TokenRecordReader } from "./token-continuation.js";
import { tokenPrefillRefusal } from "../shared/token-continuation.js";
import { newTakeText } from "../shared/stopped-generation.js";
import { hasProviderRuntime, providerRuntimeFor } from "./provider-runtime.js";
import { imageInputEntryPointsOpen } from "../shared/image-input-release.js";
import { activeBudgetedFacts, activeBudgetedFactsForRewrite } from "../shared/fact-selection.js";
import { formatFactsMessage } from "../shared/story-facts.js";
import {
  streamModel,
  type DeltaConsumer,
  type PartialOutputCollector,
  type ReasoningConsumer
} from "./generation-stream.js";
import { activeLeaf, activePath, nodeById, pathTo } from "../shared/story-tree.js";
import { resolveRewriteDestination, type GenerationSettings, type Story } from "../shared/types.js";
import { HASH_PATTERN, sha256 } from "./story-format.js";
import {
  createPromptCacheRequest,
  type PromptCacheRuntime
} from "./provider-cache-policy.js";
import {
  providerOutputRetainedByteLimit
} from "./provider-stream-output.js";
import { assertGenerationRecordCapacity } from "./story-node-generation-records.js";

export type BindGenerationIntent = (settings: GenerationSettings, context: unknown) => Promise<void>;

/** The optional side channels a streamed generation call takes, bundled into
 *  one trailing parameter instead of a run of positional callbacks —
 *  `continueStory` and `rewriteNode` had each grown past a dozen positional
 *  parameters, `providerStarted`/`bindIntent`/`onReasoning` among them, with
 *  nothing at a call site naming which was which. `server/story-service-
 *  generation.ts`'s `GenerationMutationHooks` extends this with the one
 *  field that is a caller concern, not a generation concern:
 *  `mutationRequest`. */
export interface GenerationStreamHooks {
  providerStarted?: () => void | Promise<void>;
  bindIntent?: BindGenerationIntent;
  /** Reasoning ("thinking") text, kept apart from `onDelta`'s prose at every
   *  step between here and the provider. */
  onReasoning?: ReasoningConsumer;
}

/** `continueStory`'s own hooks bag: everything `GenerationStreamHooks` has,
 *  plus the one callback that is specific to a continuation. */
export interface ContinueStoryHooks extends GenerationStreamHooks {
  tokenReader?: TokenRecordReader;
  /** Fired once, synchronously, with whatever admission actually shed to fit
   *  the fixed prompt — the only place this real, post-shedding drop set
   *  exists. A caller that wants to tell the writer what happened (rather
   *  than the pre-flight guess the context meter shows before the request is
   *  sent) reads it here; the committed Story carries no trace of it. */
  onFactsDropped?: (dropped: readonly FactBudgetDrop[]) => void;
  /** The Draft Lease / Image Object reader `continueStory` uses to resolve
   *  the request's `images` field, when it carries any. Absent is fail
   *  closed: a request that names a Draft Image with no `imageStore`
   *  supplied is refused rather than silently ignored. Production wiring
   *  (`server/story-service-generation.ts`) always supplies the story's own
   *  `StoryStore`; a caller with no images to resolve (most tests) may omit
   *  this entirely. */
  imageStore?: ImageAttachmentStore;
  /** Overrides `imageInputEntryPointsOpen()`'s build-constant default.
   *  Absent resolves through the constant, so production wiring can never
   *  open this entry point by accident. A test that needs to drive a
   *  request carrying a Draft Image through the full continuation path
   *  sets this explicitly; see shared/image-input-release.ts. */
  imageEntryPointsOpen?: boolean;
}

export async function autonameStory(
  id: string,
  stories: ProviderStoryRuntime<"autonameStory">,
  settingsStore: SettingsStore,
  promptCacheRuntime: PromptCacheRuntime,
  signal: AbortSignal,
  providerStarted: () => void | Promise<void> = () => {},
  autonameId?: string,
  expectedTitle?: string,
  bindIntent?: BindGenerationIntent
): Promise<Story> {
  const snapshot = await stories.loadForMutation(id);
  if (expectedTitle !== undefined && snapshot.title !== expectedTitle) {
    throw new HttpError(409, "The story title changed before naming began. Try again if you still want a new name.");
  }
  const line = activePath(snapshot);
  if (line.length === 0) throw new HttpError(400, "Write some of the story before asking the model to name it.");
  const { settings, promptCache, writing } = await settingsStore.loadGeneration("utility");
  let raw = "";
  const titleSettings = { ...settings, maxTokens: Math.min(settings.maxTokens, 64) };
  // A known window shrinks the prose excerpt: ~3 chars/token, minus the facts,
  // author brief, title guidance, and fixed framing that must ride along whole.
  // The guard then covers facts plus the builder-owned fixed texts, so a long
  // story with a small fact is shortened rather than refused. Factless stories
  // keep the pre-facts 24k excerpt byte-for-byte when title guidance is empty.
  // Autoname has no request scan context. Resolve state anchors against the
  // active line, but do not let keyed activation match the prose excerpt.
  const titleBudgeted = activeBudgetedFacts(snapshot, {
    contextParts: [],
    requestPath: line,
    chapterBreaks: [],
    nodes: []
  });
  const titleFacts = formatFactsMessage(titleBudgeted.kept);
  const authorBrief = resolveAuthorBrief(snapshot.authorBrief, settings.systemPrompt);
  const briefChars = Math.min(authorBrief.trim().length, 2_000);
  const titleGuidance = writing?.titleGuidance ?? "";
  const promptCharBudget = settings.contextWindow === null
    || (titleFacts === null && titleGuidance.length === 0)
    ? MAX_STORY_CONTEXT_CHARS
    : Math.min(
        MAX_STORY_CONTEXT_CHARS,
        Math.max(1_000, (settings.contextWindow - titleSettings.maxTokens) * 3
          - (titleFacts?.length ?? 0) - briefChars - titleGuidance.length - 800)
      );
  // The char budget stays fixed across a possible rebuild below — a few Facts
  // shorter than assumed only makes it more conservative, never wrong.
  const { plan: titlePlan } = admitFactsIntoPrompt(
    titleSettings,
    titleBudgeted.kept,
    null,
    (factsMessage) => autonamePrompt(
      snapshot,
      authorBrief,
      promptCharBudget,
      factsMessage,
      titleGuidance
    )
  );
  const titlePrompt = titlePlan.prompt;
  await bindIntent?.(titleSettings, { kind: "title", messages: renderPromptPlan(titlePrompt) });
  try {
    for await (const delta of streamCompletion(titleSettings, titlePrompt, signal, {
      providerStarted,
      promptCache: createPromptCacheRequest(promptCacheRuntime, promptCache, id, titlePrompt.operation),
      storySampling: storySamplingBias(snapshot)
    })) {
      raw += delta;
      if (raw.length > 4_096) throw new GeneratedTitleError("The model returned far more than a title. Try again.");
    }
  } catch (error) {
    if (error instanceof GeneratedTitleError) throw new GenerationResultError(502, error.message);
    throw error;
  }
  if (signal.aborted) {
    throw new GenerationStoppedError("Story naming was cancelled");
  }
  let title: string;
  try {
    title = normalizeGeneratedTitle(raw);
  } catch (error) {
    if (error instanceof GeneratedTitleError) throw new GenerationResultError(502, error.message);
    throw error;
  }
  try {
    return await stories.commitProviderEffect(id, {
      kind: "autoname",
      expectedTitle: snapshot.title,
      title,
      autonameId
    });
  } catch (error) {
    if (error instanceof HttpError && error.code === "story_manifest_requires_successor") throw error;
    if (error instanceof HttpError && !(error instanceof GenerationResultError)) {
      throw new GenerationResultError(error.status, error.message);
    }
    throw error;
  }
}
export async function currentModel(settingsStore: SettingsStore): Promise<string> {
  const settings = await settingsStore.load();
  return settings.provider === "dry-run" ? "dry-run" : settings.model;
}
export async function continueStory(
  id: string,
  body: Record<string, unknown>,
  stories: ProviderStoryRuntime<"continueStory">,
  settingsStore: SettingsStore,
  promptCacheRuntime: PromptCacheRuntime,
  generationAdmission: GenerationAdmissionRegistry,
  onDelta: DeltaConsumer,
  signal: AbortSignal,
  hooks: ContinueStoryHooks = {}
): Promise<Story | null> {
  const preceding = body.advisorDirections === undefined ? [] : parseAdvisorDirections(body.advisorDirections);
  if (preceding.length && (body.parentId === undefined || body.appendTo !== undefined
    || body.merge !== undefined || body.alternative !== undefined || body.images !== undefined
    || !requireString(body.instruction, "instruction").trim())) {
    throw new HttpError(400, "Advisor directions require sibling takes without new images.");
  }
  let snapshot: Promise<LoadedGenerationSettings> | undefined;
  const loadGeneration = () => snapshot ??= settingsStore.loadGeneration("prose", preceding.length ? signal : undefined);
  const dropped = new Map<string, FactBudgetDrop>();
  const collectDrops = (items: readonly FactBudgetDrop[]) => {
    for (const item of items) dropped.set(item.factId, item);
  };
  const visible = await prepareContinuation(id, body, stories, loadGeneration, promptCacheRuntime,
    generationAdmission, onDelta, signal, preceding.length ? { ...hooks, onFactsDropped: collectDrops } : hooks);
  if (!visible || !("generate" in visible)) return visible;
  const requests: PreparedContinuation[] = [];
  for (const instruction of preceding) {
    const sibling = await prepareContinuation(id, { parentId: body.parentId, instruction, genId: randomUUID() },
      stories, loadGeneration, promptCacheRuntime, generationAdmission, null, signal,
      { imageStore: hooks.imageStore, onFactsDropped: collectDrops });
    if (!sibling || !("generate" in sibling)) return sibling;
    requests.push(sibling);
  }
  requests.push(visible);
  if (preceding.length) hooks.onFactsDropped?.([...dropped.values()]);
  await hooks.bindIntent?.(visible.settings, preceding.length
    ? { kind: "advisor-directions", continuations: requests.map((request) => request.intent) }
    : visible.intent);
  const start = hooks.providerStarted ?? (() => {});
  const effect = preceding.length
    ? await generateAdvisorContinuations(requests, signal, start)
    : await visible.generate(signal, start);
  if (!effect) {
    if (preceding.length && signal.aborted) visible.rememberStoppedGenerationHandoff();
    return null;
  }
  try {
    const committed = await stories.commitProviderEffect(id, effect);
    // This attempt committed directly (it never stopped, so it never captured
    // its own handoff above) — any handoff still sitting in this genId's slot
    // belongs to an earlier, superseded attempt (Stop raced a retry that then
    // completed on its own). That attempt's stop-save can no longer be the
    // one true record of this genId, so its revision pin must go now, not
    // wait for a stop-save commit that will never come. A duplicate-genId
    // commit above (`changed: false`) still resolves rather than throwing, so
    // it discards here too. A thrown commit must not reach this line — the
    // lease and handoff stay intact for whatever retry follows.
    generationAdmission.discardSupersededGenerationRecordHandoff(id, effect.genId!);
    return committed;
  } catch (error) {
    // Stop can arrive during token lookup, after the provider terminal.
    // The later save needs the same metadata as a stop during streaming.
    if (error instanceof GenerationStoppedError) visible.rememberStoppedGenerationHandoff();
    if (error instanceof HttpError
      && error.code === "story_manifest_requires_successor") {
      throw error;
    }
    if (error instanceof GenerationResultError) throw error;
    if (error instanceof HttpError && error.status === 404) {
      throw new GenerationResultError(
        409,
        "The story was deleted while writing."
      );
    }
    throw error;
  }
}

async function prepareContinuation(
  id: string,
  body: Record<string, unknown>,
  stories: ProviderStoryRuntime<"continueStory">,
  loadGeneration: () => Promise<LoadedGenerationSettings>,
  promptCacheRuntime: PromptCacheRuntime,
  generationAdmission: GenerationAdmissionRegistry,
  onDelta: DeltaConsumer | null,
  signal: AbortSignal,
  hooks: ContinueStoryHooks
): Promise<PreparedContinuation | Story | null> {
  const { onFactsDropped, onReasoning, imageStore } = hooks;
  if (signal.aborted) return null;
  const draftImageReferences = parseWorkerContinueImages(body.images);
  if (draftImageReferences.length > 0 && !imageInputEntryPointsOpen(hooks.imageEntryPointsOpen)) {
    // The whole feature is inactive in this release: refuse a request that
    // names a Draft Image before it does any other work, the same way the
    // staging routes refuse (shared/image-input-release.ts).
    throw new HttpError(400, "Image input is not available in this release.", "image_input_not_supported");
  }
  if (draftImageReferences.length > 0 && imageStore === undefined) {
    // Fail closed: a caller with a Draft Image to resolve but no reader to
    // resolve it with is a programming error, not a request the writer
    // could cause. Every production call site supplies `imageStore`.
    throw new HttpError(500, "Image resolution is not available for this request.", "image_input_not_supported");
  }
  const requestedInstruction = (optionalString(body.instruction) ?? "").trim();
  // Stamped on whatever this generation commits, so a Stop that races the commit
  // can tell "already saved" from "nothing saved yet".
  const genId = requireString(body.genId, "genId");
  const hasParentId = hasDefinedProperty(body, "parentId");
  const requestedAppendTo = optionalString(body.appendTo);
  if (body.alternative !== undefined && (!hasParentId || requestedAppendTo !== null || draftImageReferences.length > 0)) {
    throw new HttpError(400, "A token alternative requires a sibling take without new images.");
  }
  const merge = body.merge === undefined ? null : parseTakeMerge(body.merge);
  if (merge && body.alternative !== undefined) throw new HttpError(400, "Choose a merge or a token alternative.");
  if (merge && (!hasParentId || requestedAppendTo !== null || draftImageReferences.length)) {
    throw new HttpError(400, "A merge requires a sibling parent and cannot append or attach images.");
  }
  if (merge?.mode === "merge" && !requestedInstruction) throw new HttpError(400, "Enter a merge instruction.");
  if (hasParentId && requestedAppendTo !== null) throw new HttpError(400, "Choose parentId or appendTo, not both");
  if (requestedAppendTo !== null && requestedInstruction.length > 0) {
    throw new HttpError(400, "Appending to a node requires an empty instruction");
  }
  const story = await stories.loadForMutation(id);
  if (hasCommittedGeneration(story, genId)) return story;
  if (signal.aborted) return null;
  let parentId: string | null;
  let appendTo = requestedAppendTo;
  let expectedTextHash: string | null = null;
  let contextParts;
  // Captured only on the append path, before the model runs: the exact
  // affected range a Generation Record needs is the tail this request adds,
  // which only the pre-append length can place.
  let appendSegmentStart: number | null = null;
  const prefill = body.alternative === undefined ? null : await prepareTokenContinuation(story, body, hooks.tokenReader);
  if (prefill !== null) {
    parentId = prefill.part.parentId;
    contextParts = prefill.contextParts;
  } else if (appendTo !== null) {
    const target = requireNode(story, appendTo);
    if (activeLeaf(story)?.id !== target.id) throw new HttpError(409, "The node being continued is no longer the active leaf.");
    if (target.role === "summary") throw new HttpError(400, "Cannot write inside a summary — continue with a new node.");
    const crossesChapterBreak = story.chapterBreaks.some((chapterBreak) => chapterBreak.parentPartId === target.id);
    // A stored part records the exact provider input it was generated from,
    // so an append that would attach a new image can never mutate the
    // target's existing text. It always creates a new child take instead,
    // exactly like a chapter break appearing mid-stream already forces
    // (settled decision; image-input rollout plan).
    const forcesNewChild = crossesChapterBreak || draftImageReferences.length > 0;
    parentId = forcesNewChild ? target.id : target.parentId;
    if (forcesNewChild) {
      appendTo = null;
    } else {
      // A genuine append to this existing node's history — unlike the
      // crosses-break branch above, which retargets to a brand-new take —
      // so its Generation Record capacity must be checked before the paid
      // provider request below ever starts, not just at commit time.
      assertGenerationRecordCapacity(target);
      expectedTextHash = requireString(body.expectedTextHash, "expectedTextHash");
      if (!HASH_PATTERN.test(expectedTextHash)) throw new HttpError(400, "Invalid expectedTextHash");
      if (sha256(target.text) !== expectedTextHash) throw new HttpError(409, "The node being continued changed before writing began.");
      appendSegmentStart = target.text.length;
    }
    contextParts = activePath(story);
  } else {
    const supplied = body.parentId;
    if (hasParentId && supplied !== null && typeof supplied !== "string") {
      throw new HttpError(400, "parentId must be a string or null");
    }
    parentId = hasParentId ? supplied as string | null : activeLeaf(story)?.id ?? null;
    if (parentId !== null) {
      requireNode(story, parentId);
      await stories.hydratePath(story, parentId);
      if (signal.aborted) return null;
    }
    contextParts = parentId === null ? [] : pathTo(story, parentId);
  }
  const sources = merge ? await loadTakePair(stories, story, merge) : null;
  if (sources && sources[0].parentId !== parentId) throw new HttpError(400, "The takes have a different parent.");
  // Resolve before admission builds the prompt: a plain Retake reuses all of
  // the target take's own attachments, a Retake with a prompt combines them
  // with newly drafted images, and an append never carries either (settled
  // decisions). Refuses image_attachment_duplicate/image_attachment_expired
  // before any Image Object byte is read.
  const resolvedImages = prefill || merge
    ? { attachments: prefill?.part.imageAttachments ?? [], leaseIds: [] }
    : await resolveContinueStoryImages(imageStore ?? null, id, story, parentId, appendTo, draftImageReferences);
  // One read, not two: `settings` and `imageInputCapability` both come out of
  // `settingsStore.loadGeneration`'s single snapshot
  // (`SettingsV2Store.loadRuntime`, server/settings-v2-store.ts). Reading
  // them as two independent calls let a settings save land between the two
  // reads and pair one route's provider settings with a DIFFERENT route's
  // stored capability. `imageInputCapability` is the active route's own
  // stored image-input override, if this directory carries one — a
  // rolled-back writer's own explicit verdict, honored on read even though no
  // path in this release can set it yet. It is resolved unconditionally,
  // alongside settings, rather than only when the request turns out to carry
  // an image: `continuationImageCapability` below never calls
  // `resolveImageInputCapability` for a text-only request, so this value sits
  // unused for the common case, and the request's own text-only bytes never
  // change either way. Writing prompts come from that same active revision.
  const { settings, promptCache, imageInputCapability, writing, llamaSlots } = await loadGeneration();
  if (signal.aborted) return null;
  const genuineAppend = appendTo !== null;
  if (prefill !== null) {
    if (!hasProviderRuntime(settings)) throw new HttpError(400, "Select a llama.cpp preset to continue from a token.");
    const refusal = tokenPrefillRefusal(providerRuntimeFor(settings).preset, supportsAssistantPrefill(settings));
    if (refusal !== null) throw new HttpError(400, refusal);
  }
  const instruction = prefill?.part.instruction ?? resolveContinueRequestDirection(
    merge?.mode === "synthesize" ? SYNTHESIS_DIRECTION : requestedInstruction,
    writing ?? DEFAULT_WRITING_PROMPT_SETTINGS,
    genuineAppend
  );
  const budgetedFacts = activeBudgetedFacts(story, {
    contextParts,
    chapterBreaks: story.chapterBreaks,
    nodes: story.nodes,
    ...(sources ? { selectedText: mergeFactScanText(instruction, sources.map((part) => part.text)) } : { instruction })
  });
  const model = settings.provider === "dry-run" ? "dry-run" : settings.model;
  // Record it now: a Stop that saves the partial must credit this model, even if
  // the user switches models while the stream is still running.
  if (onDelta) generationAdmission.rememberModel(id, genId, model);
  // The stored override rides in ahead of built-in model knowledge, exactly
  // the explicit-override-first order `resolveImageInputCapability`
  // (shared/image-input-capabilities.ts) already documents.
  // The virtual part already carries its inherited images in context.
  const newImages = prefill === null ? resolvedImages.attachments : [];
  const imageCapability = continuationImageCapability(
    contextParts,
    newImages,
    {
      protocol: providerRuntimeFor(settings).protocol ?? "dry-run",
      remoteModelId: model,
      override: imageInputCapability?.imageInput,
      overrideTokenCeiling: imageInputCapability?.imageTokenCeiling
    }
  );
  const imageStrategy = imageCapability?.support === "supported" ? imageCapability.strategy : null;
  // Compatible endpoints get SillyTavern-style assistant prefill. Providers that
  // reject prefill must first echo a short exact boundary which we strip below.
  const promptInstruction = merge ? mergeDirection(merge.mode, instruction) : instruction;
  const continuationAssembly = assembleContinuation({
    story,
    settings,
    contextParts,
    instruction: promptInstruction,
    appendLast: prefill === null ? genuineAppend : "token",
    images: newImages
  });
  const { plan: fullPlan, admission } = admitFactsIntoPrompt(
    settings,
    budgetedFacts.kept,
    continuationAssembly.authorsNote,
    sources ? (facts) => addMergeSources(continuationAssembly.plan(facts), sources) : continuationAssembly.plan,
    (plan) => continuationReservation(plan, imageStrategy, sources !== null),
    sources !== null
  );
  // A merge requires both sibling drafts. Only single-line continuations
  // may shorten history and recall passages.
  const continuation = sources ? fullPlan : fitContinuationHistory(
    fullPlan, story, contextParts, instruction, admission, settings, imageStrategy
  );
  if (continuation === null) {
    throw new HttpError(400, "The last story part and images exceed the context window. Shorten the part or increase the context window.");
  }
  assertImageContextAdmitted(continuation.prompt, imageCapability);
  // Use the provider's Author's Note fold for both completed and stopped records.
  const recordEntries = providerFoldsAuthorsNote(settings)
    ? foldContinuationAuthorsNote(continuation.entries)
    : continuation.entries;
  const continuationRecordSourceEntries = prefill === null ? recordEntries : inlinePrefill(recordEntries, prefill.part.id);
  const mergeEntries = merge ? mergeRecordEntries(story, recordEntries, settings.provider, model) : undefined;
  // `admission.dropped` alone misses whatever the story's own Facts budget or
  // a Fact's own budgetTokens cap already removed from `budgetedFacts.kept`
  // before admission ever saw it — combine both so a Fact that never reached
  // the prompt is never reported as if nothing had been dropped (issue #281
  // review finding I).
  onFactsDropped?.([...budgetedFacts.dropped, ...admission.dropped]);
  if (onDelta && !genuineAppend) generationAdmission.rememberContinueDirection(id, genId, instruction);
  const intent = {
    kind: "continue",
    story: { title: story.title, nodes: story.nodes, chapterBreaks: story.chapterBreaks },
    contextPartIds: [...contextParts, ...(sources ?? [])].map((part) => part.id),
    ...(prefill === null ? {} : { prefill: prefill.part.text }),
    // Preserve existing recovery identities for unchanged requests. If
    // history was fitted, bind the exact selection and recalled passages.
    ...(continuation === fullPlan ? {} : { fittedPromptHash: sha256(JSON.stringify(continuation.prompt)) }),
    facts: admission.factsMessage,
    authorsNote: continuationAssembly.authorsNote,
    authorsNoteDepth: story.authorsNoteDepth ?? null,
    authorBrief: story.authorBrief ?? null,
    instruction: promptInstruction,
    appendTo,
    parentId
  };
  const prefix = prefill?.part.text ?? "";
  const continuationOutput = continuation.requiresEcho
    ? new AnchoredOutputFilter(continuation.leftAnchor, "", "", true)
    : undefined;
  // Filled only when the request actually asked for and received token
  // probabilities (server/token-probability-capture.ts decides that, not
  // here) — a failure anywhere in that path leaves this null rather than
  // failing the generation; token probabilities are a diagnostic.
  const tokenProbabilities: TokenProbabilityCollector = { record: null };
  const generationRecordCollector: GenerationRecordCollector = { effective: null };
  // Read only on a genuine stop or clean timeout, to hand a later, separate
  // save a truthful digest of what this attempt actually sent the client —
  // never trusted from that later request's own body. Otherwise discarded
  // along with the completed `raw` text.
  const partialOutput: PartialOutputCollector = { text: "" };
  const reasoning = reasoningCapture(settings, onReasoning);
  // Filled by whichever stream actually ran, with the exact credentials it
  // resolved (server/providers.ts's `ProviderSecretsCollector`) — read below
  // alongside the committed prose so a thought split across the reasoning
  // and prose channels can be caught jointly (`reasoningSafeToStore`).
  const providerSecrets: ProviderSecretsCollector = { secrets: [] };
  const reasoningForTake = (generated: string, prose: string) => {
    // The prefill separates the thought from the first generated bytes.
    // Check their original boundary as well as the text the writer sees.
    const captured = prefill === null ? reasoning.collector.record
      : reasoningSafeToStore(reasoning.collector.record, generated, providerSecrets.secrets);
    return reasoningSafeToStore(captured, prose, providerSecrets.secrets);
  };
  const rememberStoppedGenerationHandoff = () => {
    if (!onDelta || partialOutput.text.trim().length === 0) return;
    const emittedText = prefix + partialOutput.text;
    const reasoningSafeWithRawProse = reasoningForTake(partialOutput.text, emittedText);
    const handoff = captureGenerationRecordHandoff({
      mergeParentId: sources?.[0].parentId,
      provider: settings.provider,
      model,
      operation: continuation.prompt.operation,
      appendSegmentStart,
      collector: generationRecordCollector,
      story,
      entries: continuationRecordSourceEntries,
      emittedText,
      prefill: prefill === null ? undefined : {
        parentId: prefill.part.parentId,
        length: prefix.length,
        digest: sha256(prefix),
        metadata: {
          prefillEdits: prefill.edits,
          imageAttachments: prefill.part.imageAttachments
        }
      },
      // A chapter break can change an append into a trimmed new take before
      // the client saves it. Check both possible saved forms now, while the
      // provider credentials are still available.
      reasoning: reasoningSafeToStore(
        reasoningSafeWithRawProse,
        newTakeText(emittedText, prefill !== null),
        providerSecrets.secrets
      )
    });
    if (handoff !== null) generationAdmission.rememberGenerationRecordHandoff(id, genId, handoff);
  };
  const generate: PreparedContinuation["generate"] = async (signal, providerStarted) => {
    // Load Image Object bytes only now: every local admission check above
    // already passed, and each one gets verified against its own recorded
    // metadata before it can reach a provider (image-input rollout plan).
    // Distinct object ids only: the same Image Object can occur on more than
    // one active story part, and loading it once still lets every occurrence
    // reference the same bytes.
    const activeImages = activeImageAttachments(continuation.prompt);
    const imageBytes = activeImages.length === 0
      ? undefined
      : await loadActiveImageBytes(imageStore ?? null, id, activeImages);
    // Declare before the provider sees any bytes, so
    // server/story-provider-mutation.ts's `publishStarted` can read the ids
    // back for the durable receipt and the pin that keeps them readable for
    // the round trip (settled decision D7). Only the take's own newly
    // resolved attachments matter here: an inherited attachment is already
    // protected by the current manifest's own pin, and only a drafted one has
    // a Draft Lease to remove after commit.
    stories.declareImageResolution?.(
      resolvedImages.attachments.map((attachment) => attachment.objectId),
      resolvedImages.leaseIds
    );
    let raw: string | null;
    try {
      // A Stop during leading whitespace must not save a prefix-only take.
      let pendingPrefix = prefix;
      const emit: DeltaConsumer = onDelta === null ? () => {} : prefill === null ? onDelta : (delta) => {
        if (pendingPrefix && !delta.trim()) {
          pendingPrefix += delta;
          return;
        }
        const text = pendingPrefix + delta;
        pendingPrefix = "";
        return onDelta(text);
      };
      raw = await streamModel(settings, continuation.prompt, signal, emit, {
        tokenPrefill: prefill?.part.text,
        output: continuationOutput,
        providerStarted,
        promptCache: createPromptCacheRequest(
          promptCacheRuntime,
          promptCache,
          id,
          continuation.prompt.operation
        ),
        storySampling: storySamplingBias(story),
        tokenProbabilities,
        generationRecord: generationRecordCollector,
        partialOutput,
        onReasoning: reasoning.onReasoning,
        providerSecrets,
        imageBytes,
        imageCapability
      });
    } catch (error) {
      // A clean provider timeout after the opening already diverged from the
      // required echo is a timeout masking an echo rejection. The rejection
      // is the truth: rethrow it without the clean-timeout stamp, so a caller
      // that preserves streamed prose on timeouts keeps none of this output.
      const timeout = timeoutProvenanceOf(error);
      if (timeout !== null && continuationOutput?.prefixRejected === true) {
        throw rejectedContinuationEcho();
      }
      // The TUI offers clean-timeout prose through the same later createNode
      // save as a user Stop. Preserve its server-owned metadata before the
      // timeout leaves this request.
      if (timeout !== null) rememberStoppedGenerationHandoff();
      throw error;
    }
    if (raw === null) {
      if (continuationOutput?.prefixRejected === true) {
        throw rejectedContinuationEcho();
      }
      // A genuine stop: whatever streamed is what the client already has and
      // may separately ask to save via createNode, keyed by this same genId.
      // Hand off what this attempt actually sent, so that later commit can
      // attach a truthful Generation Record instead of none at all — but only
      // when the provider layer captured something, which happens only once a
      // byte actually streamed (never for a stop before the first one).
      // Aborting a group after a sibling failure is not a user Stop.
      if (body.advisorDirections === undefined) rememberStoppedGenerationHandoff();
      return null;
    }
    if (continuation.requiresEcho && continuationOutput?.matchedPrefix !== true) {
      throw rejectedContinuationEcho();
    }
    // A continuation owns its first character: it may be a space, punctuation,
    // newline, or the rest of an unfinished word. The prepared effect rechecks
    // the current story at the short terminal phase and deduplicates a racing
    // Stop by generation ID.
    const parent = parentId === null ? null : nodeById(story, parentId);
    const committedText = appendTo === null ? newTakeText(prefix + raw, prefill !== null) : raw;
    const generationRecord = finalizeRequiredGenerationRecord({
      kind: appendTo === null ? "continue" : "append",
      createdAt: new Date().toISOString(),
      ...(appendTo === null || appendSegmentStart === null
        ? {}
        : { range: { start: appendSegmentStart, end: appendSegmentStart + committedText.length } }),
      provider: settings.provider,
      model,
      operation: continuation.prompt.operation,
      entries: () => mergeEntries ?? continuationRecordEntries(story, continuationRecordSourceEntries),
      collector: generationRecordCollector
    });
    return {
      kind: "continue",
      parentId,
      appendTo,
      expectedTextHash,
      instruction,
      mergeInstruction: merge ? true : undefined,
      text: committedText,
      model,
      genId,
      expectedParentActiveChildId: parent?.activeChildId ?? null,
      expectedAppendActiveChildId: appendTo === null
        ? null
        : nodeById(story, appendTo)?.activeChildId ?? null,
      expectedActiveRootId: story.activeRootId,
      expectedActiveLeafId: activePath(story).at(-1)?.id ?? null,
      expectedLineFingerprint: appendTo === null ? activeProseFingerprint(story) : undefined,
      tokenProbabilities: tokenProbabilities.record,
      ...(prefill === null ? {} : { tokenProbabilityOffset: prefix.length, prefillEdits: prefill.edits }),
      generationRecord,
      reasoning: reasoningForTake(raw, committedText),
      imageAttachments: resolvedImages.attachments.length === 0 ? undefined : resolvedImages.attachments,
      cancelled: signal
    };
  };
  return { settings, llamaSlots, intent, generate, rememberStoppedGenerationHandoff };
}

export async function rewriteNode(
  id: string,
  partId: string,
  body: Record<string, unknown>,
  stories: ProviderStoryRuntime<"rewriteNode">,
  settingsStore: SettingsStore,
  promptCacheRuntime: PromptCacheRuntime,
  onDelta: DeltaConsumer,
  signal: AbortSignal,
  rewriteId?: string,
  takeId?: string,
  partials?: PartialRewriteStash,
  hooks: GenerationStreamHooks = {}
): Promise<string | null> {
  const { providerStarted = () => {}, bindIntent, onReasoning } = hooks;
  if (signal.aborted) return null;
  const start = body.start;
  const end = body.end;
  const expected = requireString(body.expected, "expected");
  const attemptId = body.attemptId === undefined
    ? undefined
    : requireString(body.attemptId, "attemptId");
  const destination = resolveRewriteDestination(body.destination);
  const requested = (optionalString(body.instruction) ?? "").trim();
  const selectionWords = countWordsForTarget(expected);
  // A few highlighted words is thesaurus use: bare replacement wording, no seam
  // contract — the contract's exact boundary echoes are what small models fail at.
  const phraseMode = selectionWords !== null && selectionWords <= PHRASE_REWRITE_MAX_WORDS;
  // Plain regenerates of any length also go bare: their word band is absolute
  // and their output budget tight, so a model that "continues the story" instead
  // of replacing still fails cleanly — and live testing showed the seam contract
  // failing on every small model while bare replacement succeeded.
  const bareMode = phraseMode || requested === "";
  // No instruction = the popover's Regenerate button: same events, fresh prose.
  const instruction = requested !== ""
    ? requested
    : phraseMode
      ? "Reword this: give a different word or short phrase with the same meaning that fits the sentence seamlessly."
      : "Write this passage again. Keep what happens the same, but find fresh words, images, and rhythm.";
  const story = await stories.loadForMutation(id);
  if (signal.aborted) return null;
  const part = activePath(story).find((node) => node.id === partId);
  if (part === undefined) throw new HttpError(404, `Node not found on the active path: ${partId}`);
  if (
    typeof start !== "number" || typeof end !== "number" ||
    !Number.isInteger(start) || !Number.isInteger(end) ||
    start < 0 || end <= start || end > part.text.length
  ) throw new HttpError(400, "Invalid selection range");
  if (part.text.slice(start, end) !== expected) {
    throw new HttpError(409, "The selection no longer matches the stored text — reload the story.");
  }
  // The public rewrite route selects from activePath, which excludes chapter
  // summaries. Thus only an explicit take destination mints a new node here.
  // Every other destination appends a record to this existing node.
  if (destination !== "take") assertGenerationRecordCapacity(part);
  const originalText = part.text;
  const budgetedFacts = activeBudgetedFactsForRewrite(story, partId, instruction, expected);
  const { settings, promptCache, writing } = await settingsStore.loadGeneration("prose");
  if (signal.aborted) return null;
  const rewriteGuidance = writing?.rewriteGuidance ?? "";
  // A fresh nonce makes the rewrite markers and output terminator impossible to
  // collide with prose already in the story.
  const tag = `rw-${randomUUID().slice(0, 8)}`;
  const rewriteAuthorBrief = resolveAuthorBrief(story.authorBrief, settings.systemPrompt);
  // Rewriting is a precision task: high temperatures break exact seam copying
  // long before they improve prose. A plain regenerate also gets a hard output
  // budget, so a model that ignores the word band runs out after a few dozen
  // tokens and fails cleanly instead of streaming paragraphs first.
  //
  // Computed before admission, and passed to it below, so admission reserves
  // the output budget this request actually sends. Passing the unmodified
  // `settings` there instead once reserved the far larger global maxTokens —
  // Facts could be shed, or the rewrite refused outright, to make room for an
  // output the request was never going to produce (issue #281 review finding
  // G).
  const rewriteSettings: GenerationSettings = {
    ...settings,
    // A null temperature normally defers to the provider default — too hot here.
    temperature: settings.temperature === null
      ? null
      : Math.min(settings.temperature, REWRITE_MAX_TEMPERATURE),
    maxTokens: requested === "" && selectionWords !== null
      ? Math.min(settings.maxTokens, rewriteOutputBudget(selectionWords))
      : settings.maxTokens
  };
  // Measure the fixed rewrite prompt from the semantic plan so admission cannot
  // drift from later prompt wording.
  const { plan, admission } = admitFactsIntoPrompt(
    rewriteSettings,
    budgetedFacts.kept,
    null,
    (factsMessage) => {
      const common = {
        story,
        facts: factsMessage,
        partId,
        start,
        end,
        expected,
        instruction,
        lengthTarget: lengthTarget(expected, requested !== ""),
        authorBrief: rewriteAuthorBrief,
        tag
      };
      return bareMode
        ? phraseRewritePlan({ ...common, passage: !phraseMode, guidance: rewriteGuidance })
        : rewritePlan({
          ...common,
          assistantPrefill: supportsAssistantPrefill(settings),
          guidance: rewriteGuidance
        });
    }
  );
  await bindIntent?.(rewriteSettings, {
    kind: "rewrite",
    story: { title: story.title, nodes: activePath(story), chapterBreaks: story.chapterBreaks },
    facts: admission.factsMessage,
    authorBrief: story.authorBrief ?? null,
    partId,
    start,
    end,
    expected,
    instruction,
    bareMode,
    phraseMode,
    destination,
    ...operationGuidanceContext(rewriteGuidance)
  });
  const rewriteGenerationRecordCollector: GenerationRecordCollector = { effective: null };
  const rewriteGenerationRecordEntries = promptEntriesInline(
    lowerPromptForProvider(rewriteSettings, plan.prompt)
  );
  const requireLeftAnchor = plan.leftAnchor.length > 0 && plan.prompt.turns.at(-1)?.role !== "assistant";
  const output = new AnchoredOutputFilter(plan.leftAnchor, plan.rightAnchor, plan.endMarker, requireLeftAnchor, {
    beforeTail: plan.beforeTail,
    spaceAfterPrefix: plan.spaceAfterPrefix,
    anchorWrapTag: `${tag}-right`
  });
  const spliceReplacement = (streamed: string) => rewriteReplacement({
    streamed,
    tag,
    endMarker: plan.endMarker,
    phraseMode,
    bareMode,
    plainRegenerateWords: requested === "" ? selectionWords : null,
    originalText,
    start,
    end,
    leadingWhitespace: plan.leadingWhitespace,
    trailingWhitespace: plan.trailingWhitespace
  });
  // The splice fields alone, without a Generation Record — everything a
  // reservation can size before a stream has run and a record can be
  // captured. `rewriteEffect` below adds the record on top of this for the
  // two callers (a stash, a commit) that need the actual effect.
  const rewriteEffectBase = (replacementText: string) => ({
    kind: "rewrite" as const,
    nodeId: partId,
    expectedText: originalText,
    expectedInstruction: part.instruction,
    expectedUpdatedAt: part.updatedAt,
    text: originalText.slice(0, start) + replacementText + originalText.slice(end),
    attribution: attributionAfterReplacement(
      activeHumanAttribution(part),
      start,
      end,
      replacementText.length,
      originalText.length
    ),
    rewrittenSpans: rewrittenSpansAfterReplacement(part.rewrittenSpans, start, end, replacementText.length),
    rewriteId,
    takeId,
    destination
  });
  const rewriteEffect = (replacementText: string) => ({
    ...rewriteEffectBase(replacementText),
    // Recomputed at every call: the collector's captured effective parameters
    // fill in progressively as the stream (and any retry) runs, so the
    // eventual real commit and any earlier stash must each read whatever the
    // collector holds at that moment, not a value frozen when this closure
    // was created.
    generationRecord: finalizeRequiredGenerationRecord({
      kind: destination === "take" ? "rewrite-take" : "rewrite-in-place",
      createdAt: new Date().toISOString(),
      // In the resulting (committed) text's coordinates: unchanged prose
      // before `start` keeps its offset, but the replacement's own length —
      // not the length of the passage it replaced — decides where it ends.
      range: { start, end: start + replacementText.length },
      provider: rewriteSettings.provider,
      model: rewriteSettings.provider === "dry-run" ? "dry-run" : rewriteSettings.model,
      operation: plan.prompt.operation,
      entries: () => rewriteGenerationRecordEntries,
      collector: rewriteGenerationRecordCollector
    })
  });
  // What the stream delivered so far — the only prose a stopped or
  // timed-out rewrite can still keep (issue #339). The stash records it
  // with a ready splice only when the left seam held and the cleaned prose
  // is committable; every rejection stashes nothing, so a later settle
  // finds nothing and changes nothing.
  const reservation = partials === undefined || attemptId === undefined
    ? null
    : partials.reserve(
        id,
        partId,
        attemptId,
        maximumPartialRewriteRecordRetainedBytes({
          storyId: id,
          nodeId: partId,
          attemptId,
          streamedDigest: rewriteStreamDigest(""),
          // The complete original keeps every byte that can survive outside
          // the replacement. The provider limit below covers all new text.
          // No Generation Record exists yet — the reservation adds the
          // codec's own worst case on top of this base (see
          // maximumPartialRewriteRecordRetainedBytes).
          effect: rewriteEffectBase(originalText.slice(start, end))
        }, providerOutputRetainedByteLimit(rewriteSettings))
      );
  const reasoning = reasoningCapture(rewriteSettings, onReasoning);
  // See continueStory's own comment on this box: filled by whichever stream
  // actually ran, read alongside the committed replacement below.
  const providerSecrets: ProviderSecretsCollector = { secrets: [] };
  try {
    let streamed = "";
    const stashPartial = () => {
      if (partials === undefined || reservation === null || output.prefixRejected) return null;
      const result = spliceReplacement(streamed);
      if (result.kind !== "replacement") return null;
      const record = {
        storyId: id,
        nodeId: partId,
        attemptId: reservation.attemptId,
        streamedDigest: rewriteStreamDigest(streamed),
        effect: rewriteEffect(result.text)
      };
      partials.remember(reservation, record);
      return record;
    };
    let replacement: string | null;
    try {
      replacement = await streamModel(rewriteSettings, plan.prompt, signal, async (delta) => {
        streamed += delta;
        await onDelta(delta);
      }, {
        output,
        providerStarted,
        promptCache: createPromptCacheRequest(promptCacheRuntime, promptCache, id, plan.prompt.operation),
        storySampling: storySamplingBias(story),
        generationRecord: rewriteGenerationRecordCollector,
        onReasoning: reasoning.onReasoning,
        providerSecrets
      });
    } catch (error) {
      if (timeoutProvenanceOf(error) !== null) {
        // A clean provider timeout after the opening already diverged from
        // the required echo is a timeout masking a seam rejection: rethrow
        // the rejection without the clean-timeout stamp, and stash nothing.
        if (output.prefixRejected) throw rejectedRewriteLeftAnchor();
        stashPartial();
      }
      throw error;
    }
    if (replacement === null) {
      stashPartial();
      return null;
    }
    if (requireLeftAnchor && !output.matchedPrefix) {
      throw rejectedRewriteLeftAnchor();
    }
    // The end marker is required even when nothing follows the selection: without
    // it, a rewrite at the end of the story is an unverifiable free continuation.
    if (plan.endMarker.length > 0 && !output.matchedContract) {
      throw new GenerationResultError(502, (plan.rightAnchor.length > 0
        ? "The model did not reconnect the replacement to the exact text after it; nothing was saved."
        : "The model did not finish its replacement cleanly; nothing was saved.") + SMALL_MODEL_POINTER);
    }
    const spliced = spliceReplacement(replacement);
    if (spliced.kind === "empty") {
      throw new GenerationResultError(502, "The model returned only markers; nothing was saved.");
    }
    if (spliced.kind === "over-band") {
      throw new GenerationResultError(
        502,
        `The model replaced ${spliced.selectionWords} ${spliced.selectionWords === 1 ? "word" : "words"} with ${spliced.replacementWords}; ` +
          "nothing was saved. Try again, or add an instruction if you want something longer."
      );
    }
    // The provider output is now fully verified. Preserve the ready effect
    // before entering the cancellable commit so Stop or a deadline during the
    // story lock wait can settle the exact prose the writer already received.
    const fullRecord = stashPartial();
    try {
      const node = await stories.commitProviderEffect(id, {
        ...rewriteEffect(spliced.text),
        updatedAt: new Date().toISOString(),
        reasoning: reasoningSafeToStore(reasoning.collector.record, spliced.text, providerSecrets.secrets),
        cancelled: signal
      });
      if (fullRecord !== null) partials?.clear(fullRecord);
      return node.id;
    } catch (error) {
      if (!(error instanceof GenerationStoppedError) && fullRecord !== null) {
        partials?.clear(fullRecord);
      }
      if (error instanceof HttpError
        && error.code === "story_manifest_requires_successor") {
        throw error;
      }
      if (error instanceof HttpError && error.status === 404) {
        throw new GenerationResultError(
          409,
          "The story was deleted while rewriting."
        );
      }
      throw error;
    }
  } finally {
    if (partials !== undefined && reservation !== null) {
      partials.releaseEmpty(reservation);
    }
  }
}
/**
 * A concrete word target beats "about the same length": models act on numbers and
 * ignore vague guidance, and a rewrite that silently triples the passage disturbs
 * the pacing of everything around it. The band is ±20%, with a floor of ±3 words
 * so a short phrase isn't given an absurdly tight range. An instruction that asks
 * for something longer or shorter still wins — but a plain regenerate has no
 * instruction to defer to, so its ceiling is absolute.
 */
function lengthTarget(passage: string, instructed: boolean): string {
  const words = countWordsForTarget(passage);
  // No word-like segments at all (a lone em-dash, an ellipsis): there is no honest
  // number to give, but the model still needs a length rule or it will run on.
  if (words === null) {
    return instructed
      ? "Length: keep your replacement about as long as the passage it replaces, unless the instruction asks otherwise."
      : "Length: keep your replacement about as long as the passage it replaces.";
  }
  const { low, high } = wordBand(words);
  return (
    `Length: the passage you are replacing is ${words} ${words === 1 ? "word" : "words"}. ` +
    `Your replacement should be about the same length — roughly ${low}–${high} words. ` +
    (instructed
      ? "Only depart from that if the instruction explicitly asks for something longer or shorter."
      : `Never exceed ${high} words.`)
  );
}
/** Selections at or below this word count skip the seam contract entirely. */
const PHRASE_REWRITE_MAX_WORDS = 4;
// Issue #277 stage 1: point a writer whose seam contract just failed at the
// reliable fallback — a plain regenerate skips the exact-boundary step
// entirely. Remove this pointer once stage 2 gives an instructed rewrite a
// bare mode of its own, so the seam contract stops being the only path.
const SMALL_MODEL_POINTER = " Smaller models often cannot complete this exact-boundary step; a plain regenerate (a rewrite with no instruction) is the reliable alternative.";
function rejectedRewriteLeftAnchor(): GenerationResultError {
  return new GenerationResultError(502, "The model did not reconnect the replacement to the exact text before it; nothing was saved." + SMALL_MODEL_POINTER);
}
function rejectedContinuationEcho(): GenerationResultError {
  return new GenerationResultError(502, "The model did not continue from the exact final characters; nothing was saved.");
}
/** Exact boundary copying degrades quickly above this temperature. */
const REWRITE_MAX_TEMPERATURE = 0.6;
/** Output budget for a plain regenerate: the largest replacement the word-band
 *  guard would accept, at a generous 4 tokens per word (safe for non-Latin
 *  scripts), plus room for the seam contract (echoed left anchor, right anchor,
 *  end marker). A model that ignores the band is truncated a few dozen tokens
 *  in — and, lacking the contract, fails cleanly instead of splicing. */
function rewriteOutputBudget(selectionWords: number): number {
  const { high, slack } = wordBand(selectionWords);
  return 48 + 4 * (high + slack);
}
