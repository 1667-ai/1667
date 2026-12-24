import type { GenerationSettings } from "../shared/types.js";
import { sliceUnicodeScalarPrefix } from "../shared/unicode.js";
import { SAMPLE_COMPARISON } from "../shared/take-merge.js";
import { SAMPLE_DIRECTIONS } from "../shared/story-advisors.js";
import {
  activeImageAttachments,
  renderPromptPlan,
  type ChatMessage,
  type PromptOperation,
  type PromptPlan,
  type StablePromptBlock,
  type VolatilePromptBlock
} from "../shared/prompt-plan.js";
import {
  assertImageBearingBodyFits,
  assertImageContextAdmitted
} from "./generation-admission.js";
import type { ImageInputCapabilityResolution } from "../shared/image-input-capabilities.js";
import { ProviderError } from "./errors.js";
import {
  isProviderObject as isObject,
  parseProviderStreamEvent as parseEvent,
  requireProviderOutputWithinLimit as requireOutputWithinLimit
} from "./provider-stream-output.js";
import { streamTextCompletion } from "./text-completion-provider.js";
import { checkLlamaCppTemplatePrefill } from "./llama-cpp-template.js";
import { postLlamaCppTokenize } from "./context-probe.js";
import { providerUrl } from "./provider-url.js";
import {
  PROMPT_CACHE_POLICY_OFF,
  type PreparedPromptCachePlan,
  type PromptCacheRequest
} from "./provider-cache-policy.js";
import {
  buildAnthropicMessagesRequestBody,
  buildOpenAiChatRequestBody
} from "./provider-request-body.js";
import {
  createProviderStreamRedactor,
  providerReasoningPolicyFor,
  providerRuntimeFor,
  redactProviderSecrets,
  resolveProviderHeaders
} from "./provider-runtime.js";
import { providerSseEvents } from "./provider-sse.js";
import {
  createTokenProbabilityCapture,
  dryRunProbabilityStep,
  refuseTokenProbabilities,
  tokenProbabilitiesRefused,
  tokenProbabilityRefusalKey,
  type TokenProbabilityCollector
} from "./token-probability-capture.js";
import {
  createReasoningRelay,
  type ReasoningConsumer,
  type ReasoningStreamDelta
} from "./provider-reasoning-relay.js";
import { requireLogitBiasFamilyAvailable } from "./provider-sampling.js";
import type { StorySamplingBias } from "./sampling-phrase-bias.js";
import {
  ANTHROPIC_MESSAGES_EFFECTIVE_FIELDS,
  createGenerationRecordCapture,
  dryRunEffectiveParameters,
  OPENAI_CHAT_EFFECTIVE_FIELDS,
  type GenerationRecordCollector
} from "./generation-record-capture.js";
import { streamSubscription } from "./subscription-adapter.js";
export { ProviderError } from "./errors.js";
export type { ChatMessage, PromptPlan } from "../shared/prompt-plan.js";
export { forgetRefusedTokenProbabilities } from "./token-probability-capture.js";
export type { TokenProbabilityCollector } from "./token-probability-capture.js";
export type { GenerationRecordCollector } from "./generation-record-capture.js";
export type { ReasoningConsumer, ReasoningStreamDelta } from "./provider-reasoning-relay.js";

/** The provider terminal and its optional finish reason. A protocol terminal
 * can occur without a finish reason. */
export interface StreamOutcome {
  finishReason: "stop" | "length" | null;
  providerTerminal: boolean;
}

/** `streamCompletion`'s optional trailing values, grouped into one object
 * (issue #341) rather than a growing run of positional parameters — adding
 * `storySampling` as a fourth trailing optional would have made a seventh
 * positional parameter overall. `storySampling` is the one story's own
 * phraseBias/bannedStrings overlay; every caller that has no story in play
 * (title and summary generation) omits it, which resolves exactly as it did
 * before a story could contribute anything (`resolveSamplingBiasForSettings`,
 * server/sampling-phrase-bias.ts). The three private generators below each
 * take this same object, rather than re-threading its fields positionally
 * (issue #341 finding 5): `streamCompletion` hands it on whole, and each
 * generator destructures only the fields its own body reads, so no layer in
 * between can grow one field of it without the others. */
export interface StreamCompletionOptions {
  readonly tokenPrefill?: string;
  readonly outcome?: StreamOutcome;
  readonly providerStarted?: () => void | Promise<void>;
  readonly promptCache?: PromptCacheRequest;
  readonly storySampling?: StorySamplingBias;
  readonly tokenProbabilities?: TokenProbabilityCollector;
  /** Filled once, at whichever attempt's body a caller ultimately keeps —
   *  see server/generation-record-capture.ts. Absent for a caller that has
   *  no use for a Generation Record (autoname is excluded by design). */
  readonly generationRecord?: GenerationRecordCollector;
  readonly onReasoning?: ReasoningConsumer;
  readonly providerSecrets?: ProviderSecretsCollector;
  /** Normalized Image bytes, by object id, for every image block the prompt
   *  carries. Required when the prompt has an image; omitted by every caller
   *  that never attaches one. See server/provider-request-body.ts's
   *  `imageBytes` parameter.
   *
   *  `server/generation-http.ts`'s `continueStory` loads each active image's
   *  Normalized Image bytes from the story object store, only after
   *  `assertImageContextAdmitted` and the fixed-context admission both pass,
   *  and supplies them here. It never reads the object store before
   *  admission, so a request that will be refused never pays for that read. */
  readonly imageBytes?: ReadonlyMap<string, Uint8Array>;
  /** The resolved Image Input capability for this exact model and protocol
   *  (shared/image-input-capabilities.ts's `resolveImageInputCapability`).
   *  Omitted, this fails closed: a prompt that carries an image without one
   *  is refused rather than silently sent.
   *
   *  `server/generation-http.ts`'s `continueStory` calls
   *  `resolveImageInputCapability` with the request's protocol, remote model
   *  id, and the model's stored `imageInput` override (schema 3 settings),
   *  and passes the result here. */
  readonly imageCapability?: ImageInputCapabilityResolution;
}

/** Filled once a stream resolves the provider's own credentials — the exact
 *  values `outputRedactor` and the reasoning relay's own redactor
 *  (server/provider-reasoning-relay.ts) already scrub against. A caller that
 *  later needs to check a captured thought jointly with the take's prose
 *  (server/reasoning-capture.ts's `reasoningSafeToStore`) reads this rather
 *  than resolving credentials a second, possibly divergent way — `settings`
 *  at that point may not be the exact object a provider adjusted internally
 *  (`server/summary-take.ts`'s `summarySettings`, for one). Left at its
 *  caller-supplied default (empty) by dry-run alone, which resolves no
 *  credentials. A text route fills it like any other: it resolves auth and
 *  custom headers, and a connection with `splitThinkTags` on streams
 *  reasoning that a caller has to check against the prose. */
export interface ProviderSecretsCollector {
  secrets: readonly string[];
}

export function streamCompletion(
  settings: GenerationSettings,
  prompt: PromptPlan,
  signal: AbortSignal,
  options: StreamCompletionOptions = {}
): AsyncGenerator<string> {
  const protocol = providerRuntimeFor(settings).protocol as string | undefined;
  if (protocol === "openai-codex-responses" || protocol === "anthropic-subscription-messages") {
    return streamSubscription(settings, prompt, signal, options);
  }
  switch (settings.provider) {
    case "dry-run":
      return streamDryRun(settings, prompt, signal, options);
    case "anthropic":
      return streamAnthropic(settings, prompt, signal, options);
    case "openai-compatible":
      return streamOpenAiCompatible(settings, prompt, signal, options);
    case "text-completion":
      return streamTextCompletion(settings, prompt, signal, options);
  }
}

async function* streamOpenAiCompatible(
  settings: GenerationSettings,
  prompt: PromptPlan,
  signal: AbortSignal,
  options: StreamCompletionOptions
): AsyncGenerator<string> {
  const {
    outcome, providerStarted, promptCache, storySampling, tokenProbabilities,
    onReasoning, providerSecrets, imageBytes, imageCapability
  } = options;
  assertImageContextAdmitted(prompt, imageCapability);
  const { headers, secrets } = resolveProviderHeaders(settings, {
    "content-type": "application/json"
  });
  if (providerSecrets !== undefined) providerSecrets.secrets = secrets;
  const prepared = preparePromptCache(promptCache, prompt);
  const body = await buildOpenAiChatRequestBody(
    settings, prompt, prepared.wire, { signal, storySampling }, imageBytes
  );
  const runtime = providerRuntimeFor(settings);
  // Token replacement needs the exact prefix even on a server with
  // --no-prefill-assistant. Preserve the ordinary Continue wire format.
  if (options.tokenPrefill && runtime.preset === "llama-cpp") {
    await checkLlamaCppTemplatePrefill(settings, options.tokenPrefill, signal);
    body.continue_final_message = true;
    body.add_generation_prompt = false;
  }
  assertImageBearingBodyFits(body, activeImageAttachments(prompt).length > 0);
  const generationRecord = createGenerationRecordCapture(
    options.generationRecord,
    "openai-chat-completions",
    OPENAI_CHAT_EFFECTIVE_FIELDS
  );
  const tokenProbabilityKey = tokenProbabilityRefusalKey(settings);
  if (tokenProbabilitiesRefused(tokenProbabilityKey)) {
    // Paid once per model: a prior request already learned this endpoint
    // rejects the fields, so this one never asks again (issue #291 phase 2,
    // point 6) — mirrors SAMPLING_REFUSED's temperature strip below. Only
    // fields this request actually asked for are worth recording as skipped;
    // a request that never set top_logprobs never had it to lose.
    const skipped = ["logprobs", "top_logprobs"].filter((field) => field in body);
    delete body.logprobs;
    delete body.top_logprobs;
    generationRecord.recordCachedRefusalSkip(skipped);
  }
  const requestedAlternatives = typeof body.top_logprobs === "number" ? body.top_logprobs : null;
  const totalDeadline = new AbortController();
  const totalDeadlineFailure = new Error("Model request exceeded its total deadline.");
  const totalTimer = setTimeout(() => {
    totalDeadline.abort(totalDeadlineFailure);
  }, runtime.timeouts.totalMs);
  const requestSignal = AbortSignal.any([signal, totalDeadline.signal]);
  // Reasoning-family models reject `max_tokens` (renamed `max_completion_tokens`)
  // and any non-default temperature. The rejection is a 400 that arrives before
  // any stream data, so the request can be retried with the body adjusted; a
  // stream that has already produced data is never retried.
  try {
    for (let attempt = 0; ; attempt++) {
      let streamed = false;
      const outputRedactor = createProviderStreamRedactor(secrets);
      // Fresh per attempt, exactly like `outputRedactor`: a retried
      // attempt's partial reasoning is never mixed with the one that
      // succeeds, and reasoning bytes never count against the prose budget
      // or vice versa (server/provider-reasoning-relay.ts).
      const reasoning = createReasoningRelay(settings, secrets, onReasoning);
      // Fresh per attempt: only the attempt that actually finishes ever
      // calls capture.finish() below, so a retried attempt's partial capture
      // (if any) is never mixed with the one that succeeds.
      const capture = createTokenProbabilityCapture(
        tokenProbabilities, requestedAlternatives, secrets,
        runtime.preset === "llama-cpp" ? (ids) => postLlamaCppTokenize(
          settings, ids, { with_pieces: true }, AbortSignal.any([requestSignal, AbortSignal.timeout(1500)])
        ) : undefined,
        runtime.preset === "koboldcpp"
      );
      try {
        let decodedBytes = 0;
        for await (const data of providerSseEvents(
          settings,
          providerUrl(settings, "/chat/completions"),
          body,
          headers,
          secrets,
          requestSignal,
          redactProviderSecrets,
          providerStarted,
          prepared.commit,
          isOpenAiActivityEvent,
          isOpenAiTerminalEvent,
          signal,
          () => clearTimeout(totalTimer)
        )) {
          streamed = true;
          if (data === "[DONE]") {
            if (outcome !== undefined) outcome.providerTerminal = true;
            const tail = outputRedactor.finish();
            if (tail.length > 0) yield tail;
            await reasoning.finish();
            await capture.finish();
            generationRecord.finish(body);
            return;
          }
          const parsed = parseEvent(data, secrets);
          const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
          if (isObject(choice) && typeof choice.finish_reason === "string" && outcome !== undefined) {
            outcome.finishReason = choice.finish_reason === "length" ? "length" : "stop";
          }
          // With per-token timings off, llama.cpp includes timings on a
          // content chunk when a stop releases previously buffered text.
          const stopRelease = runtime.preset === "llama-cpp" && body.timings_per_token !== true
            && isObject(parsed.timings) && isObject(choice) && choice.finish_reason == null;
          capture.observe(choice, stopRelease);
          const delta = isObject(choice) && isObject(choice.delta) ? choice.delta.content : undefined;
          if (typeof delta === "string" && delta.length > 0) {
            decodedBytes = requireOutputWithinLimit(settings, decodedBytes, delta);
            const safe = outputRedactor.push(delta);
            if (safe.length > 0) yield safe;
          }
          const reasoningDelta = isObject(choice) && isObject(choice.delta)
            ? choice.delta.reasoning_content
            : undefined;
          if (typeof reasoningDelta === "string" && reasoningDelta.length > 0) {
            await reasoning.push(reasoningDelta, openAiReasoningTokenCount(parsed));
          }
        }
        const tail = outputRedactor.finish();
        if (tail.length > 0) yield tail;
        await reasoning.finish();
        await capture.finish();
        generationRecord.finish(body);
        return;
      } catch (error) {
        const tail = outputRedactor.finish();
        if (tail.length > 0) yield tail;
        await reasoning.finish();
        // Any text already streamed is what a stopped-partial commit will
        // save, so the body that produced it is worth recording even though
        // this attempt is about to fail or retry.
        if (streamed) generationRecord.finish(body);
        if (error === totalDeadlineFailure) {
          throw new ProviderError("Model request exceeded its total deadline.", null, "", {
            timeout: "provider-total"
          });
        }
        if (streamed || attempt >= 3) throw error;
        const beforeAdjustment = { ...body };
        if (!adjustRejectedParameter(body, error, settings)) throw error;
        generationRecord.recordRetryAdjustment(beforeAdjustment, body, attempt);
      }
    }
  } finally {
    clearTimeout(totalTimer);
  }
}

/** Rewrites the request body to drop or rename a parameter an OpenAI-style 400
 *  names as unsupported. Returns whether a retry is worthwhile. */
function adjustRejectedParameter(
  body: Record<string, unknown>,
  error: unknown,
  settings: GenerationSettings
): boolean {
  if (!(error instanceof ProviderError) || error.status !== 400) return false;
  let detail: Record<string, unknown>;
  try {
    const parsed = JSON.parse(error.body) as unknown;
    detail = isObject(parsed) && isObject(parsed.error) ? parsed.error : {};
  } catch {
    return false;
  }
  if (detail.code === "unsupported_parameter" && detail.param === "max_tokens" && "max_tokens" in body) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
    return true;
  }
  if (
    (detail.code === "unsupported_value" || detail.code === "unsupported_parameter")
    && detail.param === "temperature"
    && "temperature" in body
  ) {
    delete body.temperature;
    return true;
  }
  if (
    detail.code === "unsupported_parameter"
    && (detail.param === "top_logprobs" || detail.param === "logprobs")
    && ("logprobs" in body || "top_logprobs" in body)
  ) {
    delete body.logprobs;
    delete body.top_logprobs;
    refuseTokenProbabilities(tokenProbabilityRefusalKey(settings));
    return true;
  }
  return false;
}

async function* streamAnthropic(
  settings: GenerationSettings,
  prompt: PromptPlan,
  signal: AbortSignal,
  options: StreamCompletionOptions
): AsyncGenerator<string> {
  const {
    outcome, providerStarted, promptCache, storySampling, onReasoning,
    providerSecrets, imageBytes, imageCapability
  } = options;
  assertImageContextAdmitted(prompt, imageCapability);
  const { headers, secrets } = resolveProviderHeaders(settings, {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01"
  });
  if (providerSecrets !== undefined) providerSecrets.secrets = secrets;
  const prepared = preparePromptCache(promptCache, prompt);
  const body = await buildAnthropicMessagesRequestBody(
    settings, prompt, prepared.wire, { signal, storySampling }, imageBytes
  );
  assertImageBearingBodyFits(body, activeImageAttachments(prompt).length > 0);
  const generationRecord = createGenerationRecordCapture(
    options.generationRecord,
    "anthropic-messages",
    ANTHROPIC_MESSAGES_EFFECTIVE_FIELDS
  );
  const refusalKey = samplingRefusalKey(settings);
  if (SAMPLING_REFUSED.has(refusalKey)) {
    // Only worth recording if this request actually asked for temperature;
    // a request with no writer-set temperature never had one to lose.
    const skipped = "temperature" in body ? ["temperature"] : [];
    delete body.temperature;
    generationRecord.recordCachedRefusalSkip(skipped);
  }
  const runtime = providerRuntimeFor(settings);
  let decodedBytes = 0;
  // One deadline covers the retry too. Each attempt starts its own total timer,
  // so a rejection arriving near the deadline would otherwise buy the retry a
  // second full budget.
  const totalDeadline = new AbortController();
  const totalDeadlineFailure = new Error("Model request exceeded its total deadline.");
  const totalTimer = setTimeout(() => {
    totalDeadline.abort(totalDeadlineFailure);
  }, runtime.timeouts.totalMs);
  const requestSignal = AbortSignal.any([signal, totalDeadline.signal]);
  // The catalog records which models dropped sampling, but a model typed by
  // hand — or added after the last catalog read — has no such record. The
  // rejection is a 400 that arrives before any stream data, so the request can
  // be retried without the parameter; a stream that has already produced data
  // is never retried.
  try {
    for (let attempt = 0; ; attempt++) {
      const outputRedactor = createProviderStreamRedactor(secrets);
      // Fresh per attempt, exactly like `outputRedactor` — see
      // server/provider-reasoning-relay.ts.
      const reasoning = createReasoningRelay(settings, secrets, onReasoning);
      let streamed = false;
      try {
        for await (const data of providerSseEvents(
          settings,
          providerUrl(settings, "/v1/messages"),
          body,
          headers,
          secrets,
          requestSignal,
          redactProviderSecrets,
          providerStarted,
          prepared.commit,
          isAnthropicActivityEvent,
          isAnthropicTerminalEvent,
          signal,
          () => clearTimeout(totalTimer)
        )) {
          streamed = true;
          const parsed = parseEvent(data, secrets);
          if (parsed.type === "error") {
            const err = isObject(parsed.error) ? parsed.error : {};
            const detail = redactProviderSecrets(
              typeof err.message === "string" ? err.message : data,
              secrets
            ).slice(0, 300);
            throw new ProviderError(`Anthropic stream error: ${detail}`);
          }
          if (parsed.type === "message_stop") {
            if (outcome !== undefined) outcome.providerTerminal = true;
            const tail = outputRedactor.finish();
            if (tail.length > 0) yield tail;
            await reasoning.finish();
            generationRecord.finish(body);
            return;
          }
          if (parsed.type === "message_delta" && isObject(parsed.delta) && typeof parsed.delta.stop_reason === "string" && outcome !== undefined) {
            outcome.finishReason = parsed.delta.stop_reason === "max_tokens" ? "length" : "stop";
          }
          if (parsed.type === "content_block_delta" && isObject(parsed.delta) && parsed.delta.type === "text_delta") {
            const text = parsed.delta.text;
            if (typeof text === "string" && text.length > 0) {
              decodedBytes = requireOutputWithinLimit(settings, decodedBytes, text);
              const safe = outputRedactor.push(text);
              if (safe.length > 0) yield safe;
            }
          }
          if (parsed.type === "content_block_delta" && isObject(parsed.delta) && parsed.delta.type === "thinking_delta") {
            const thinking = parsed.delta.thinking;
            if (typeof thinking === "string" && thinking.length > 0) {
              await reasoning.push(thinking);
            }
          }
        }
        const tail = outputRedactor.finish();
        if (tail.length > 0) yield tail;
        await reasoning.finish();
        generationRecord.finish(body);
        return;
      } catch (error) {
        const tail = outputRedactor.finish();
        if (tail.length > 0) yield tail;
        await reasoning.finish();
        if (streamed) generationRecord.finish(body);
        if (error === totalDeadlineFailure) {
          throw new ProviderError("Model request exceeded its total deadline.", null, "", {
            timeout: "provider-total"
          });
        }
        if (streamed || attempt >= 1) throw error;
        const beforeAdjustment = { ...body };
        if (!dropRejectedAnthropicSampling(body, error)) throw error;
        generationRecord.recordRetryAdjustment(beforeAdjustment, body, attempt);
        SAMPLING_REFUSED.add(refusalKey);
      }
    }
  } finally {
    clearTimeout(totalTimer);
  }
}

/** Models observed to reject sampling outright, keyed by endpoint and model.
 * The writer's stored temperature is their preference and stays untouched; this
 * records only what a provider has already refused, so the refusal is paid once
 * per model rather than on every request. Process-local by design: it is an
 * observation about a remote endpoint, not settings. */
const SAMPLING_REFUSED = new Set<string>();

function samplingRefusalKey(settings: GenerationSettings): string {
  // A plain space cannot separate the two fields safely: baseUrl "a" + model
  // "b c" and baseUrl "a b" + model "c" both join to "a b c" and would share
  // a cache entry. NUL never appears in either field and matches the
  // separator token-probability-capture.ts already uses for the same shape
  // of key.
  return `${settings.baseUrl}\0${settings.model}`;
}

export function forgetRefusedSampling(): void {
  SAMPLING_REFUSED.clear();
}

/** Anthropic names a rejected parameter in prose rather than in a `param`
 * field, so the match has to read the sentence. It stays narrow deliberately:
 * an invalid-request 400 that both names the parameter this request sent and
 * says the model does not take it. "temperature must be between 0 and 1" names
 * the same parameter and means something else entirely — that one is the
 * writer's to see, not ours to silently paper over. */
function dropRejectedAnthropicSampling(
  body: Record<string, unknown>,
  error: unknown
): boolean {
  if (!(error instanceof ProviderError) || error.status !== 400) return false;
  if (!("temperature" in body)) return false;
  let detail: Record<string, unknown>;
  try {
    const parsed = JSON.parse(error.body) as unknown;
    detail = isObject(parsed) && isObject(parsed.error) ? parsed.error : {};
  } catch {
    return false;
  }
  if (detail.type !== "invalid_request_error") return false;
  const message = typeof detail.message === "string" ? detail.message : "";
  if (!/\btemperature\b/iu.test(message)) return false;
  if (!/\b(?:deprecated|unsupported|not supported|unexpected|unrecognized)\b/iu.test(message)) {
    return false;
  }
  delete body.temperature;
  return true;
}

function isOpenAiActivityEvent(data: string): boolean {
  if (data === "[DONE]") return false;
  try {
    const parsed = JSON.parse(data) as unknown;
    const choice = isObject(parsed) && Array.isArray(parsed.choices)
      ? parsed.choices[0]
      : undefined;
    if (!isObject(choice) || !isObject(choice.delta)) return false;
    return hasNonEmptyString(choice.delta.content)
      || hasNonEmptyString(choice.delta.reasoning_content);
  } catch {
    return false;
  }
}

function isOpenAiTerminalEvent(data: string): boolean {
  return data === "[DONE]";
}

function isAnthropicActivityEvent(data: string): boolean {
  try {
    const parsed = JSON.parse(data) as unknown;
    if (
      !isObject(parsed)
      || parsed.type !== "content_block_delta"
      || !isObject(parsed.delta)
    ) return false;
    return (parsed.delta.type === "text_delta" && hasNonEmptyString(parsed.delta.text))
      || (parsed.delta.type === "thinking_delta" && hasNonEmptyString(parsed.delta.thinking));
  } catch {
    return false;
  }
}

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Some OpenAI-compatible endpoints report a running reasoning-token count
 * on `usage.completion_tokens_details.reasoning_tokens`, mirroring OpenAI's
 * own non-streaming shape. Read it when present rather than only ever
 * counting deltas — most endpoints never send it mid-stream, so this stays
 * `null` for them and the delta count below carries the whole story. */
function openAiReasoningTokenCount(parsed: Record<string, unknown>): number | null {
  const usage = isObject(parsed.usage) ? parsed.usage : undefined;
  const details = usage !== undefined && isObject(usage.completion_tokens_details)
    ? usage.completion_tokens_details
    : undefined;
  const reported = details?.reasoning_tokens;
  return typeof reported === "number" && Number.isFinite(reported) && reported >= 0
    ? reported
    : null;
}

function isAnthropicTerminalEvent(data: string): boolean {
  try {
    const parsed = JSON.parse(data) as unknown;
    return isObject(parsed) && parsed.type === "message_stop";
  } catch {
    return false;
  }
}

/** Dry-run never sends a provider request at all, so it never reaches
 * `applySamplingFields` — the OpenAI and Anthropic branches above build a
 * real request body and get this check for free. Without a check of its own,
 * a story's phrase bias or banned strings used to generate successfully
 * through dry-run while the capability matrix marks the whole sampling
 * family unavailable there and the editor's own preview reports failure
 * (issue #341 finding 2b): a writer would see a working generation that
 * disagreed with the preview that told them it would not work. Checked
 * first, before any placeholder text is produced, so dry-run refuses the
 * same story-only configuration a real request or the preview would —
 * `requireLogitBiasFamilyAvailable` (server/provider-sampling.ts) does
 * nothing when neither the profile nor the story has anything in the
 * logit-bias family configured, so dry-run keeps working exactly as before
 * whenever there is nothing to disagree about. */
async function* streamDryRun(
  settings: GenerationSettings,
  prompt: PromptPlan,
  signal: AbortSignal,
  options: StreamCompletionOptions
): AsyncGenerator<string> {
  const { outcome, storySampling, tokenProbabilities, onReasoning } = options;
  const reasoningPolicy = providerReasoningPolicyFor(settings, storySampling);
  if (reasoningPolicy?.kind === "unavailable") {
    throw new ProviderError(reasoningPolicy.message);
  }
  // Dry-run never dispatches to a provider, and the dry-run protocol never
  // authorizes images (shared/image-input-capabilities.ts), so any image on
  // this prompt is refused here rather than silently dropped.
  assertImageContextAdmitted(prompt);
  if (prompt.operation === "compare-takes") {
    yield JSON.stringify(SAMPLE_COMPARISON);
    return;
  }
  if (prompt.operation === "directions") {
    yield SAMPLE_DIRECTIONS.join("\n");
    return;
  }
  if (prompt.operation === "fact-dependencies") {
    const source = textBlocksOf(prompt).find(block => block.kind === "source")!;
    const parts = JSON.parse(source.text) as { part: number }[];
    yield JSON.stringify(parts.map(({ part }) => ({ part })));
    return;
  }
  if (prompt.operation === "fact-check" || prompt.operation === "fact-state-proposals") {
    if (outcome !== undefined) {
      outcome.finishReason = "stop";
      outcome.providerTerminal = true;
    }
    if (prompt.operation === "fact-check") yield* dryRunFactConsistency(prompt);
    else {
      const source = textBlocksOf(prompt).find((block) => block.kind === "source")!.text.trim();
      const quote = source.split(/(?<=[.!?])\s/u)[0]!;
      yield JSON.stringify([{ fact: 1, quote, text: "Dry-run Fact State." }]);
    }
    return;
  }
  requireLogitBiasFamilyAvailable(settings, "dry-run", storySampling);
  if (options.generationRecord !== undefined) options.generationRecord.effective = dryRunEffectiveParameters();
  // Fabricated reasoning, obviously synthetic and short, so the reasoning
  // path is exercisable end to end without a network provider. Arrives
  // before the prose loop, mirroring a real reasoning model's stream shape.
  let reasoningTokenCount = 0;
  for (const word of DRY_RUN_REASONING_TEXT.match(/\s*\S+/g) ?? []) {
    if (signal.aborted) return;
    reasoningTokenCount += 1;
    if (onReasoning !== undefined) {
      await onReasoning({ text: word, tokenCount: reasoningTokenCount });
    }
    await new Promise((resolve) => setTimeout(resolve, dryRunWordDelayMs(8)));
  }
  const messages = renderPromptPlan(prompt);
  const instruction = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const text = prompt.operation === "rewrite"
    ? dryRunRewrite(prompt)
    : prompt.operation === "title"
      ? instruction.includes("fork of the different story") ? "Embers on Another Road" : "The Quiet After Rain"
      : prompt.operation === "summary"
        ? dryRunSummary(prompt)
        : prompt.operation === "aside"
          ? dryRunAside(instruction)
          : dryRunContinuation(instruction);
  // Dry run reaches no endpoint and is given no credential, so it has no
  // secret that a captured token could carry back.
  const requestedAlternatives = providerRuntimeFor(settings).tokenProbabilities;
  const capture = createTokenProbabilityCapture(tokenProbabilities, requestedAlternatives, []);
  // A capture with nothing to record still needs a definite `requested` to
  // build a step from; the value is discarded either way once `capture.push`
  // sees this capture is inactive, so any in-bounds fallback does.
  const requested = requestedAlternatives ?? 1;
  let stepIndex = 0;
  // Keep the first chunk's leading boundary character: append continuations are
  // joined byte-for-byte, so a leading space is meaningful.
  for (const word of text.match(/\s*\S+/g) ?? []) {
    if (signal.aborted) return;
    yield word;
    // Dry-run really does fabricate one step per yielded chunk — it is not
    // pretending, the way an unavailable sampling knob would be (issue #291
    // phase 2). Deterministic: no clock, no randomness, so the same prompt
    // always fabricates the same record.
    capture.push(dryRunProbabilityStep(word, requested, stepIndex));
    stepIndex += 1;
    await new Promise((resolve) => setTimeout(resolve, dryRunWordDelayMs(15)));
  }
  if (outcome !== undefined) {
    outcome.finishReason = "stop";
    outcome.providerTerminal = true;
  }
  await capture.finish();
}

/** Short and obviously fabricated: dry-run reasoning exists to exercise the
 * reasoning path, never to look like a real thought. */
const DRY_RUN_REASONING_TEXT = "(dry-run) weighing two openings before picking one.";

/** Test seam (web UI #409 step 5): overrides dry-run's per-word delay —
 * reasoning (8ms) and prose (15ms) alike — with one bounded value, so a
 * browser e2e suite can watch a whole ~70-word stream inside a couple of
 * seconds instead of dry-run's real ~1s pace, without weakening any
 * assertion a slower stream would also satisfy. Read directly from
 * `process.env` by `streamDryRun` alone — no other provider stream, and no
 * `StreamCompletionOptions` field, ever consults it — so a spawned `1667
 * web` picks it up from its own child-process environment
 * (`cli/test/web-e2e-fixture.ts`'s `spawnWeb`) with no threading required.
 * Unset is the default and changes nothing: each call site keeps its own
 * literal delay. Out of bounds or not a number is treated the same as
 * unset — this is a speed knob for tests, never something a dry-run stream
 * can fail on. */
export const DRY_RUN_WORD_DELAY_VARIABLE = "AI_1667_DRY_RUN_WORD_DELAY_MS";
const DRY_RUN_WORD_DELAY_MAX_MS = 1000;

function dryRunWordDelayMs(defaultMs: number): number {
  const raw = process.env[DRY_RUN_WORD_DELAY_VARIABLE];
  if (raw === undefined || raw === "") return defaultMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > DRY_RUN_WORD_DELAY_MAX_MS) {
    return defaultMs;
  }
  return parsed;
}

/** Keep the dry-run provider useful for every plain-text operation contract.
 * The placeholder uses a short literal excerpt, so the shared validator can
 * exercise the same marker and quote checks as a real response. */
function* dryRunFactConsistency(prompt: PromptPlan): Generator<string> {
  const source = textBlocksOf(prompt)
    .find((block) => block.kind === "source")?.text
    .replace(/^Selected take:\n/u, "")
    .trim() ?? "";
  const marker = textBlocksOf(prompt)
    .find((block) => block.kind === "completion-marker")?.text
    .match(/\[\[fact-consistency-complete-[a-f0-9]+\]\]/u)?.[0]
    ?? "[[fact-consistency-complete-dry-run]]";
  const candidate = source.split(/(?<=[.!?])\s/u)[0] ?? source;
  const quote = candidate === source && source.length > 1
    ? source.slice(0, -1)
    : candidate;
  yield `FACT: 1\nQUOTE: ${quote}\nSTATEMENT: Dry-run placeholder.\n${marker}`;
}

// Rewrite and summary operations never carry an image block (Image Input
// stays out of scope for both). An image block has no `.text`, so narrow it
// away once, right where the blocks are gathered, every remaining member of
// the union has `.text`, so no further narrowing is needed downstream.
function textBlocksOf(prompt: PromptPlan): readonly (StablePromptBlock | VolatilePromptBlock)[] {
  return prompt.turns.flatMap((turn) => turn.blocks)
    .filter((block): block is StablePromptBlock | VolatilePromptBlock => block.kind !== "image");
}

function dryRunSummary(prompt: PromptPlan): string {
  const blocks = textBlocksOf(prompt);
  const source = blocks.find((block) => block.kind === "source")?.text ?? "";
  const completionMarker = blocks.find((block) => block.kind === "completion-marker")
    ?.text.match(/\[\[summary-complete-[a-f0-9]+\]\]/)?.[0]
    ?? "[[summary-complete-dry-run]]";
  const excerpt = source.replace(/^\[Part \d+\]\n/gm, "").trim().slice(0, 1_200);
  return [
    "STORY SO FAR",
    "",
    excerpt || "No source prose was available.",
    "",
    "BRANCH-POINT STATE",
    "",
    "This summary was prepared in dry-run mode. Connect a model in Settings for a detailed continuity record.",
    "",
    completionMarker
  ].join("\n");
}

/** Echo both required boundaries and the end marker so the dry-run
 *  follows the same contract as a real model.
 *  The stand-in matches the highlighted length: a one-word thesaurus tap must
 *  get a word back, not a fixed sentence spliced into the prose. */
function dryRunRewrite(prompt: PromptPlan): string {
  const standIn = "placeholder prose from dry-run mode — connect a real model in Settings for real rewrites".split(" ");
  const blocks = textBlocksOf(prompt);
  const selectionText = blocks.find((block) => block.kind === "selection")?.text ?? "";
  const boundaryText = blocks.filter((block) => block.kind === "boundary").map((block) => block.text).join("\n");
  // Phrase rewrites carry no end marker; their tag is on the excerpt block.
  const marker = /\[\[end-(rw-[a-f0-9]+)\]\]/.exec(boundaryText);
  const tag = marker?.[1] ?? /<(rw-[a-f0-9]+)-excerpt>/.exec(selectionText)?.[1];
  const selection = tag === undefined
    ? null
    : new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(selectionText)?.[1];
  const words = selection == null ? standIn.length : Math.max(1, selection.match(/\S+/g)?.length ?? 1);
  const replacement = Array.from({ length: words }, (_, i) => standIn[i % standIn.length]).join(" ");
  if (marker === null) return replacement;
  const rightAnchor = new RegExp(`<${marker[1]}-right>([\\s\\S]*?)</${marker[1]}-right>`).exec(boundaryText)?.[1] ?? "";
  const leftAnchor = new RegExp(`<${marker[1]}-left>([\\s\\S]*?)</${marker[1]}-left>`).exec(boundaryText)?.[1] ?? "";
  return `${leftAnchor}${replacement}${rightAnchor}${marker[0]}`;
}

function dryRunContinuation(instruction: string): string {
  const echo = /<(ct-[a-f0-9]+)-left>([\s\S]*?)<\/\1-left>/u
    .exec(instruction)?.[2] ?? "";
  const quoted = (
    echo === ""
      ? instruction
      : "Continue the unfinished passage"
  ).trim().replace(/[.!?]+$/, "");
  return (
    `${echo} The page had gone quiet when the request arrived: "${quoted}". ` +
    "No model is connected yet, so 1667 improvises in its place. Rain ticked against the window, " +
    "the lamp settled into its work, and somewhere past the margin a sentence that was not quite " +
    "finished began to pace. This is dry-run text; open Settings to connect a real model and the " +
    "story will continue in earnest from exactly this point."
  );
}

/** Aside dry-run answer: direct, non-canon, never claims the story changed. */
function dryRunAside(question: string): string {
  const trimmed = question.trim().replace(/\s+/g, " ");
  return (
    `Aside (dry-run). You asked: "${sliceUnicodeScalarPrefix(trimmed, 200)}". ` +
    "This is non-canon discussion only; the story text is unchanged. " +
    "Connect a model in Settings for a real planning answer. " +
    "Options: (1) stay close to the established facts, " +
    "(2) introduce a soft personal cost, or (3) hold the answer as a later reveal."
  );
}

function preparePromptCache(
  request: PromptCacheRequest | undefined,
  prompt: PromptPlan
): PreparedPromptCachePlan {
  return request === undefined
    ? { wire: PROMPT_CACHE_POLICY_OFF, commit: () => {} }
    : request.runtime.prepare(request.context, request.scope, prompt);
}

export { providerRoot, providerUrl } from "./provider-url.js";
