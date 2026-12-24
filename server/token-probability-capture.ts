import { isUtf8 } from "node:buffer";
import type { GenerationSettings } from "../shared/types.js";
import {
  MAX_ALTERNATIVE_TOKENS,
  MAX_TOKEN_PROBABILITY_STEPS,
  MAX_TOKEN_PROBABILITY_TEXT_CHARS,
  type AlternativeToken,
  type CapturedTokenProbabilities,
  type TokenProbabilityStep
} from "../shared/token-probabilities.js";
import { hasUnpairedSurrogate, unicodeScalarLength } from "../shared/unicode.js";
import { redactProviderSecrets } from "./provider-runtime.js";
import { openAiReasoningText } from "./provider-stream-output.js";

/**
 * The capture side of issue #291 phase 2: what server/providers.ts fills
 * while a stream runs (the collector box, the OpenAI-compatible logprobs
 * parser, dry-run's deterministic fabrication) and the process-local refusal
 * memory that keeps a model from being asked twice. Split out of
 * server/providers.ts to keep that file's HTTP/SSE mechanics under the
 * repository's file-size guideline.
 */

/** Filled as the stream runs when the request asked for token probabilities.
 *  Callers that want them pass a box the provider fills, the same pattern as
 *  `StreamOutcome` in server/providers.ts. `record` is filled exactly once,
 *  at stream finalization (`createTokenProbabilityCapture`'s `finish`) —
 *  never rebuilt per chunk. It carries the raw capture, not yet a persisted
 *  `TokenProbabilityRecord`: commit-time alignment
 *  (server/story-node-token-probabilities.ts) is what places it inside a
 *  take's stored text and turns it into one. */
export interface TokenProbabilityCollector {
  record: CapturedTokenProbabilities | null;
}

/** Mirrors providers.ts's SAMPLING_REFUSED, but for `logprobs`/
 * `top_logprobs`: models observed to reject token-probability capture
 * outright, keyed by endpoint and model. Unlike a sampling knob's silent
 * loss — which changes what the provider actually samples — losing this
 * field only loses a diagnostic the writer opted into
 * (server/provider-request-body.ts documents that distinction), so a
 * refusal is not an error. It is still remembered and paid once per model
 * rather than on every request, so a model that has already said no is
 * never asked again. Process-local by design: it is an observation about a
 * remote endpoint, not settings. */
const TOKEN_PROBABILITY_REFUSED = new Set<string>();

export function tokenProbabilityRefusalKey(settings: GenerationSettings): string {
  return `${settings.baseUrl}\0${settings.model}`;
}

export function tokenProbabilitiesRefused(key: string): boolean {
  return TOKEN_PROBABILITY_REFUSED.has(key);
}

export function refuseTokenProbabilities(key: string): void {
  TOKEN_PROBABILITY_REFUSED.add(key);
}

export function forgetRefusedTokenProbabilities(): void {
  TOKEN_PROBABILITY_REFUSED.clear();
}

/** One element of OpenAI's `choices[0].logprobs.content` array: the
 *  generated token, its own logprob, and the alternatives the model weighed
 *  with it. A malformed entry — the wrong shape, a positive or non-finite
 *  logprob, an over-long token — is skipped rather than thrown (issue #291
 *  phase 2, point 3): a broken diagnostic must never cost the writer their
 *  prose, and one bad entry among thousands must not discard the rest.
 *  Private: only `createTokenProbabilityCapture`'s `observe` calls this. */
function parseOpenAiLogprobsEntry(value: unknown, llamaCpp: boolean): TokenProbabilityStep | null {
  if (!isObject(value)) return null;
  if (!isValidTokenProbabilityText(value.token) || !isValidLogprob(value.logprob)) return null;
  const rawAlternatives = value.top_logprobs;
  if (!Array.isArray(rawAlternatives) || rawAlternatives.length > MAX_ALTERNATIVE_TOKENS) return null;
  const sampledBytes = tokenBytes(value, value.token);
  const decoded = sampledBytes && isUtf8(sampledBytes) ? sampledBytes.toString("utf8") : value.token;
  // A buffered sample can include earlier text before its last byte fragment.
  const buffered = value.token !== decoded && value.token.endsWith(decoded);
  const token = buffered ? value.token : decoded;
  if (!isValidTokenProbabilityText(token)) return null;
  const displayed = Buffer.from(token);
  const alternatives: AlternativeToken[] = [];
  let incomplete = buffered || sampledBytes === null;
  let sampledSuffix = false;
  for (const raw of rawAlternatives) {
    if (!isObject(raw) || !isValidTokenProbabilityText(raw.token) || !isValidLogprob(raw.logprob)) return null;
    // llama.cpp can omit an incomplete UTF-8 suffix from the display text.
    // Only offer the token when its text represents every recorded byte.
    const bytes = tokenBytes(raw, raw.token);
    // A buffered sample can carry only the final fragment's distribution.
    // Its ID identifies the fragment even on endpoints that omit bytes.
    const sampleId = value.id ?? value.token_id;
    const candidateId = raw.id ?? raw.token_id;
    if (sampleId != null && candidateId != null) {
      if (candidateId === sampleId && (bytes === undefined ? raw.token !== token : !bytes?.equals(displayed))) {
        incomplete = true;
      }
    } else if (raw.logprob === value.logprob) {
      const fragment = bytes === undefined ? Buffer.from(raw.token) : bytes;
      if (fragment?.length && displayed.length > fragment.length
        && displayed.subarray(-fragment.length).equals(fragment)) sampledSuffix = true;
    }
    if (bytes === null) continue;
    if (bytes) {
      if (!isUtf8(bytes)) continue;
      const alternative = bytes.toString("utf8");
      if (isValidTokenProbabilityText(alternative)) alternatives.push({ token: alternative, logprob: raw.logprob });
    } else {
      alternatives.push({ token: raw.token, logprob: raw.logprob });
    }
  }
  // Without an ID we cannot look up a buffered UTF-8 sample. OpenAI
  // reports the bytes of a single token, even outside the top choices.
  const possiblyBuffered = llamaCpp && value.id == null && value.token_id == null
    && sampledBytes != null && displayed.length > token.length;
  const step = { token, logprob: value.logprob, alternatives };
  return incomplete || ((sampledSuffix || possiblyBuffered) && !hasWholeSample(step))
    ? { ...step, alternatives: [] } : step;
}

function hasWholeSample(step: TokenProbabilityStep): boolean {
  return step.alternatives.some((item) => item.token === step.token && item.logprob === step.logprob);
}

function isValidTokenProbabilityText(value: unknown): value is string {
  return typeof value === "string"
    && !hasUnpairedSurrogate(value)
    && unicodeScalarLength(value, MAX_TOKEN_PROBABILITY_TEXT_CHARS) <= MAX_TOKEN_PROBABILITY_TEXT_CHARS;
}

function isValidLogprob(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value <= 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Undefined means text only. Null means the provider supplied invalid bytes. */
function tokenBytes(entry: unknown, token: string): Buffer | null | undefined {
  const bytes = isObject(entry) ? entry.bytes : null;
  if (bytes != null) {
    if (!Array.isArray(bytes) || bytes.length > MAX_TOKEN_PROBABILITY_TEXT_CHARS * 4
      || !bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) return null;
    return Buffer.from(bytes);
  }
  const hex = /^<0x([0-9a-f]{2})>$/iu.exec(token);
  return hex ? Buffer.from([Number.parseInt(hex[1]!, 16)]) : undefined;
}

/** Streaming decode accepts an unfinished character, but rejects a byte
 * sequence that no later fragment can complete. */
function decodedUtf8Prefix(bytes: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, { stream: true });
  } catch {
    return null;
  }
}

/** Every string a provider put in this record, in the order it sent them.
 *  Both the generated tokens and the alternatives, one after another, so a
 *  secret split across two of them is as visible here as a whole one. */
function capturedText(steps: readonly TokenProbabilityStep[]): string {
  const parts: string[] = [];
  for (const step of steps) {
    parts.push(step.token);
    for (const alternative of step.alternatives) parts.push(alternative.token);
  }
  return parts.join("");
}

/** Streamed prose passes through the stream redactor on its way out; these
 *  strings never did. A provider that returns the key it was given — in a
 *  token, in an alternative, or split across several of them — would
 *  otherwise have it written to the story bundle and read back by the viewer,
 *  which is exactly the leak the prose redactor exists to prevent.
 *
 *  A record that carries secret material is dropped whole rather than
 *  scrubbed. Partial redaction would leave a diagnostic whose tokens no longer
 *  concatenate to the prose they describe, and an endpoint that echoes a
 *  credential is not one whose alternatives are worth keeping. Losing them
 *  costs a diagnostic; keeping them costs the key. */
function carriesProviderSecret(
  steps: readonly TokenProbabilityStep[],
  secrets: readonly string[]
): boolean {
  if (secrets.length === 0) return false;
  const captured = capturedText(steps);
  return redactProviderSecrets(captured, secrets) !== captured;
}

// KoboldCpp removes the thought delimiter and, for Inkling and Muse, the message
// header (koboldcpp.py, thinkformats and strip_address_headers). The
// probability batch retains the original tokens.
const THOUGHT_DELIMITERS = [
  ["<think>", "</think>"],
  ["<seed:think>", "</seed:think>"],
  ["<|START_THINKING|>", "<|END_THINKING|>"],
  ["<|channel>thought", "<channel|>"],
  ["[THINK]", "[/THINK]"],
  ["<|content_thinking|>", "<|end_message|>"],
  ["<|content_thinking|>", "<|end_message|><|message_model|><|content_text|>"],
  ["<|channel|>analysis<|message|>", "<|start|>assistant<|channel|>final<|message|>"],
  [" to=self<|message|>", "<|eom|><|start|>assistant"],
  [" to=self<|message|>", "<|eom|><|start|>assistant to=user<|message|>"]
] as const;

/** Both the thought and a removed stop can quote the prose. The thought
 * itself can lose split UTF-8 bytes in the batch, so match the delimiter
 * and prose together. Refuse an ambiguous boundary. */
function batchedProseSteps(steps: TokenProbabilityStep[], prose: string): readonly TokenProbabilityStep[] {
  const content = prose.trimStart();
  const text = content.trimEnd();
  if (!text) return [];
  const recorded = steps.map((step) => step.token).join("");
  if (recorded === prose) return steps;
  // Gemma can emit a thought between the final sentence and its line
  // break. Keep only the whitespace contiguous with the sentence.
  function proseEnd(firstText: number): number {
    let length = text.length;
    while (length < content.length && recorded[firstText + length] === content[length]) length++;
    return firstText + length;
  }
  const leading = prose.length - content.length;
  const proseFirst = recorded.startsWith(prose.trimEnd())
    && THOUGHT_DELIMITERS.some(([opening]) => recorded.startsWith(opening, proseEnd(leading)));
  let start = proseFirst ? 0 : -1;
  let textStart = proseFirst ? leading : -1;
  for (const [, delimiter] of THOUGHT_DELIMITERS) {
    for (let i = recorded.indexOf(delimiter); i >= 0; i = recorded.indexOf(delimiter, i + delimiter.length)) {
      // The stream joins whitespace from both sides of the thought.
      // Keep only the whitespace actually sampled after the delimiter.
      const boundary = i + delimiter.length;
      let firstText = boundary;
      while (firstText < recorded.length && /\s/u.test(recorded[firstText]!)) firstText++;
      if (!recorded.startsWith(text, firstText)) continue;
      if (start >= 0) return [];
      start = boundary;
      textStart = firstText;
    }
  }
  if (start < 0) return [];
  let cursor = 0;
  let first = 0;
  while (cursor < start) cursor += steps[first++]!.token.length;
  // A delimiter can share its last token with a line break.
  if (cursor > textStart) return [];
  const end = proseEnd(textStart);
  let last = first;
  while (cursor < end) cursor += steps[last++]!.token.length;
  // Only commit-time alignment knows which whitespace the take kept.
  // Omit a token cut through non-whitespace by a stop.
  if (recorded.slice(end, cursor).trim()) {
    last--;
    // Whitespace alone can match either side of the thought.
    if (cursor - steps[last]!.token.length <= textStart) return [];
  }
  return steps.slice(first, last);
}

/** Owns one attempt's capture state end to end, so neither the state nor its
 *  interpretation has to live in server/providers.ts (issue #291 structural
 *  review, finding F2): `observe` is the OpenAI-compatible per-event parser,
 *  `push` takes an already-built step (dry-run's deterministic fabrication),
 *  and `finish` is the old `finalizeTokenProbabilities` — building the box
 *  exactly once, at stream finalization, never per chunk (issue #291 phase
 *  2, point 1).
 *
 *  A fresh instance per attempt is load-bearing: only the attempt that
 *  actually finishes ever calls `finish`, so a retried attempt's partial
 *  capture is never mixed with the one that succeeds — server/providers.ts
 *  creates one `const capture = ...` per attempt, not once per request. */
export function createTokenProbabilityCapture(
  collector: TokenProbabilityCollector | undefined,
  requestedAlternatives: number | null,
  secrets: readonly string[],
  lookupPieces?: (ids: readonly number[]) => Promise<unknown>,
  koboldCpp = false
): { observe(choice: unknown, stopRelease: boolean): void; push(step: TokenProbabilityStep): void; finish(): Promise<void> } {
  const active = collector !== undefined && requestedAlternatives !== null;
  const steps: TokenProbabilityStep[] = [];
  const unlisted: { index: number; id: number }[] = [];
  let truncated = false;
  let sawReasoning = false;
  let batched = false;
  let prose = "";
  let pending: { bytes: Buffer; token: string; logprob: number } | null = null;

  function flushIncomplete(): void {
    if (!pending) return;
    const { token, logprob } = pending;
    pending = null;
    if (token) push({ token, logprob, alternatives: [] });
  }

  function observeStep(entry: unknown, step: TokenProbabilityStep): void {
    const bytes = tokenBytes(entry, step.token);
    if (pending && !step.token && (bytes === undefined || bytes?.length === 0)) return;
    if (bytes == null || isUtf8(bytes)) {
      // Some providers switch back to text after the first bytes of a
      // character. Keep the decoded prefix, including any leading spaces.
      if (pending) {
        flushIncomplete();
        push({ ...step, alternatives: [] });
      } else {
        push(step);
        if (lookupPieces && step.token && step.alternatives.length && isObject(entry) && steps.at(-1) === step) {
          const id = entry.id ?? entry.token_id;
          if (typeof id === "number" && Number.isSafeInteger(id) && id >= 0 && id <= 0x7fff_ffff
            && Array.isArray(entry.top_logprobs)
            && !entry.top_logprobs.some((item) => isObject(item) && (item.id ?? item.token_id) === id)) {
            unlisted.push({ index: steps.length - 1, id });
          }
        }
      }
      return;
    }
    if ((pending?.bytes.length ?? 0) + bytes.length > MAX_TOKEN_PROBABILITY_TEXT_CHARS * 4) {
      truncated = true;
      return;
    }
    const combined = pending === null ? bytes : Buffer.concat([pending.bytes, bytes]);
    const logprob = (pending?.logprob ?? 0) + step.logprob;
    const token = decodedUtf8Prefix(combined);
    if (token === null) {
      // Some providers display a whole character but report only its
      // final byte. Its probabilities cannot describe the whole character.
      flushIncomplete();
      push({ ...step, alternatives: [] });
      return;
    }
    // Alternatives to individual fragments cannot replace the merged text.
    if (!isValidTokenProbabilityText(token) || !isValidLogprob(logprob)) truncated = true;
    else if (!isUtf8(combined)) pending = { bytes: combined, token, logprob };
    else {
      pending = null;
      push({ token, logprob, alternatives: [] });
    }
  }

  function push(step: TokenProbabilityStep): void {
    if (!active || truncated) return;
    if (steps.length >= MAX_TOKEN_PROBABILITY_STEPS) {
      truncated = true;
      return;
    }
    // Alignment can drop an empty step while trimming a take. Check for
    // buffered output here, while the preceding empty step is still known.
    const buffered = !(koboldCpp && batched) && steps.at(-1)?.token === "" && !hasWholeSample(step);
    steps.push(buffered ? { ...step, alternatives: [] } : step);
  }

  return {
    observe(choice: unknown, stopRelease: boolean): void {
      if (!active || truncated) return;
      // A thought can quote the eventual prose. Its probabilities would
      // then match that prose before the actual output does.
      const delta = isObject(choice) && isObject(choice.delta) ? choice.delta : undefined;
      if (openAiReasoningText(choice) !== null) {
        // llama.cpp can attach a buffered thought marker to the initial
        // role event. Once reasoning starts, no earlier step describes prose.
        if (lookupPieces && !prose && !sawReasoning) {
          steps.length = 0;
          unlisted.length = 0;
          pending = null;
        }
        sawReasoning = true;
        if (!delta?.content) return;
      }
      if (typeof delta?.content === "string") prose += delta.content;
      // OpenAI streams `logprobs.content` incrementally, one entry per
      // event; KoboldCpp sends the whole array in a final chunk — never
      // assume one element per event, and never assume every event carries
      // one (issue #291 phase 2, point 2).
      const logprobs = isObject(choice) ? choice.logprobs : undefined;
      const content = isObject(logprobs) ? logprobs.content : undefined;
      if (!Array.isArray(content)) return;
      if (!delta?.content && content.length > 1) batched = true;
      for (const entry of content) {
        if (truncated || steps.length >= MAX_TOKEN_PROBABILITY_STEPS) {
          truncated = true;
          break;
        }
        const step = parseOpenAiLogprobsEntry(entry, lookupPieces !== undefined);
        // A malformed entry is skipped, not thrown: a broken diagnostic must
        // never cost the writer their prose (issue #291 phase 2, point 3).
        // A removed stop can have the same spelling as the released text.
        // In that case even a matching token ID refers to a later position.
        if (step !== null) observeStep(entry, stopRelease ? { ...step, alternatives: [] } : step);
      }
    },
    push,
    async finish(): Promise<void> {
      // Leaves the box null, rather than storing an empty capture, when
      // nothing usable ever arrived (point 7) or when the provider returned
      // its own credential inside one.
      if (collector === undefined || requestedAlternatives === null) return;
      if (pending) {
        flushIncomplete();
        truncated = true;
      }
      // llama.cpp reports released text, which can include buffered bytes
      // or omit a stop set on the server. Check unlisted IDs in one batch.
      // Failure costs only the choices whose boundaries we cannot verify.
      if (lookupPieces && unlisted.length) {
        const result = await lookupPieces(unlisted.map(({ id }) => id)).catch(() => null);
        const tokens = isObject(result) && Array.isArray(result.tokens) ? result.tokens : [];
        unlisted.forEach(({ index, id }, position) => {
          const piece = tokens[position];
          const step = steps[index]!;
          if (!isObject(piece) || piece.id !== id || piece.piece !== step.token) {
            steps[index] = { ...step, alternatives: [] };
          }
        });
      }
      // The combined batch can arrive before the last prose delta.
      let visible = sawReasoning && batched ? batchedProseSteps(steps, prose) : steps;
      // KoboldCpp decodes each probability entry independently. An empty
      // fragment cannot be part of the next sample, even if it is unlisted.
      if (koboldCpp && batched) visible = visible.filter((step) => step.token !== "");
      const leadingWhitespace = prose.slice(0, prose.length - prose.trimStart().length);
      collector.record = visible.length === 0 || carriesProviderSecret(steps, secrets)
        ? null
        : { requested: requestedAlternatives, steps: visible, truncated, ...(leadingWhitespace && { leadingWhitespace }) };
    }
  };
}

/** A closed, fixed vocabulary for dry-run's fabricated alternatives — never
 *  derived from a clock or `Math.random()`, so the same prompt always
 *  fabricates the same record. Exactly MAX_ALTERNATIVE_TOKENS entries, so
 *  every rank a request could ask for has one to cycle to. */
const DRY_RUN_ALTERNATIVE_TOKENS: readonly string[] = [
  "the", "a", "an", "and", "but", "so", "then", "now",
  "still", "again", "there", "here", "soon", "later", "quietly", "slowly",
  "gently", "briefly", "already", "instead"
];

const DRY_RUN_BASE_LOGPROB = -0.05;
const DRY_RUN_LOGPROB_STEP = 0.4;

/** One fabricated step: the sampled token first (as a real provider's own
 *  alternatives commonly do), then `requested - 1` more descending logprobs
 *  drawn from the fixed table above, keyed off the step's position so two
 *  different positions in the same prompt do not repeat the same table
 *  entries. Dry-run really does fabricate these — it is not pretending, the
 *  way an unavailable sampling knob would be.
 *
 *  Every alternative carries the sampled token's own leading boundary. A real
 *  tokenizer puts the space before the word inside the token, so every
 *  alternative at one position begins the same way; alternatives that dropped
 *  it would sit one cell left of the sampled token in the viewer and read as
 *  a broken column rather than as the boundary it is. */
export function dryRunProbabilityStep(word: string, requested: number, stepIndex: number): TokenProbabilityStep {
  const bounded = Math.min(requested, MAX_ALTERNATIVE_TOKENS);
  const boundary = word.slice(0, word.length - word.trimStart().length);
  const alternatives: AlternativeToken[] = [{ token: word, logprob: DRY_RUN_BASE_LOGPROB }];
  for (let rank = 1; rank < bounded; rank++) {
    const candidate = DRY_RUN_ALTERNATIVE_TOKENS[(stepIndex + rank) % DRY_RUN_ALTERNATIVE_TOKENS.length]!;
    alternatives.push({
      token: `${boundary}${candidate}`,
      logprob: DRY_RUN_BASE_LOGPROB - rank * DRY_RUN_LOGPROB_STEP
    });
  }
  return { token: word, logprob: DRY_RUN_BASE_LOGPROB, alternatives };
}
