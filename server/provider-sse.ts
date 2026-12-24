import type { GenerationSettings } from "../shared/types.js";
import type { TimeoutProvenance } from "../shared/failure-envelope.js";
import { defaultConnectionTimeouts } from "../shared/settings-provider-defaults.js";
import { ProviderError } from "./errors.js";
import { isLocalModelServer, providerFetch } from "./provider-fetch.js";
import {
  EVENT_HEADROOM_MULTIPLIER,
  maxSseEventBytesFor
} from "./provider-sse-probability-budget.js";
import {
  providerErrorSummary,
  providerRuntimeFor,
  redactProviderBody
} from "./provider-runtime.js";

const MAX_ERROR_BODY_BYTES = 64 * 1024;
const MAX_SSE_EVENT_BYTES = 1024 * 1024;
const MAX_PARTIAL_EVENT_BYTES = 2 * 1024 * 1024;
const MAX_RAW_RESPONSE_BYTES = 64 * 1024 * 1024;
const MAX_EVENT_COUNT = 250_000;
const MAX_QUEUED_EVENT_MEMORY_BYTES = 2 * 1024 * 1024;

export async function* providerSseEvents(
  settings: GenerationSettings,
  url: string,
  requestBody: Record<string, unknown>,
  headers: Record<string, string>,
  secrets: readonly string[],
  signal: AbortSignal,
  redact: (value: string, secrets: readonly string[]) => string,
  providerStarted?: () => void | Promise<void>,
  requestPrepared?: () => void,
  isActivityEvent: (event: string) => boolean = () => true,
  isTerminalEvent: (event: string) => boolean = () => false,
  callerSignal: AbortSignal = signal,
  providerTransportFinished?: () => void
): AsyncGenerator<string> {
  const runtime = providerRuntimeFor(settings);
  try {
    new URL(url);
    new Headers(headers);
    JSON.stringify(requestBody);
  } catch (error) {
    throw new ProviderError(
      `Model request is invalid: ${redact(
        error instanceof Error ? error.message : String(error),
        secrets
      )}`
    );
  }
  // A property read, not a narrowed local: the timers assign from their
  // callbacks, which control-flow analysis cannot see.
  const deadlineState: { failure: ProviderDeadline | null } = { failure: null };
  const deadline = new AbortController();
  const totalTimer = setTimeout(() => {
    deadlineState.failure = {
      message: "Model request exceeded its total deadline.",
      timeout: "provider-total"
    };
    deadline.abort();
  }, runtime.timeouts.totalMs);
  let phaseTimer: ReturnType<typeof setTimeout> | null = null;
  const setPhaseTimer = (
    milliseconds: number,
    message: string,
    timeout: TimeoutProvenance
  ) => {
    if (phaseTimer !== null) clearTimeout(phaseTimer);
    phaseTimer = setTimeout(() => {
      deadlineState.failure = { message, timeout };
      deadline.abort();
    }, milliseconds);
  };
  const combinedSignal = AbortSignal.any([signal, deadline.signal]);
  try {
    const body = JSON.stringify(requestBody);
    await providerStarted?.();
    requestPrepared?.();
    // Issue #127: this deadline is the configured value, exactly as it was
    // before this program tried to derive it from the request. A server that
    // has not returned headers yet is usually unreachable or misconfigured,
    // and that case must keep failing in seconds, not in the half hour the
    // first-token phase below now tolerates.
    //
    // A local server is the exception. Ollama and llama.cpp send no headers
    // until the first output token, so this wait includes the model load and
    // the whole prefill. Ollama 0.40 with gemma4:12b took 155 seconds for a
    // prompt of 2,000 words on a computer without a GPU. The default value is
    // too short there, so only the total deadline applies. A value that the
    // writer changed still applies. A local server that does not run fails
    // quickly in any case, because the connection itself fails.
    const defaultHeaderMs = defaultConnectionTimeouts(settings.provider).responseHeaderMs;
    if (!isLocalModelServer(url) || runtime.timeouts.responseHeaderMs !== defaultHeaderMs) {
      setPhaseTimer(
        runtime.timeouts.responseHeaderMs,
        "Model server did not return response headers before the configured deadline.",
        "provider-response-header"
      );
    }
    let response: Response;
    try {
      response = await providerFetch(url, {
        method: "POST",
        headers,
        body,
        signal: combinedSignal
      }, {
        allowInsecurePrivateHttp: runtime.allowInsecureHttp
      });
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (callerSignal.aborted) throw callerSignal.reason;
      if (deadlineState.failure !== null) {
        throw providerDeadlineError(deadlineState.failure);
      }
      if (signal.aborted) throw signal.reason;
      throw new ProviderError(
        `Model request failed: ${safeMessage(error, secrets, redact)}`
      );
    }
    if (phaseTimer !== null) clearTimeout(phaseTimer);
    phaseTimer = null;
    if (!response.ok) {
      let rawText: string;
      try {
        rawText = await boundedResponseText(response);
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (callerSignal.aborted) throw callerSignal.reason;
        // A deadline here interrupts the read of a provider rejection's
        // body: the rejection is the failure, so no clean-timeout stamp.
        throw new ProviderError(
          deadlineState.failure?.message
            ?? `Model request failed (${response.status}) while reading its error body: ${
              safeMessage(error, secrets, redact)
            }`,
          response.status
        );
      }
      const text = redactProviderBody(rawText, secrets);
      throw new ProviderError(
        `Model request failed (${response.status}): ${providerErrorSummary(text)}`,
        response.status,
        text
      );
    }
    if (response.body === null) throw new ProviderError("Model response has no body");

    // Issue #127: prefill sends nothing on the stream while it runs, its cost
    // scales with prompt size, and nothing this program can observe tells a
    // server still doing legitimate prefill on a large prompt apart from a
    // dead one. Eight review rounds tried to derive a scaled deadline from
    // the request body (bytes as a proxy for prompt size, a pessimistic
    // tokens/second and bytes/token rate) and none of it could be made
    // correct: tokens/second has no floor at all — hardware, model size,
    // load, and context length all push prefill arbitrarily slow — so any
    // rate is a guess, and a guess that is too low aborts exactly the work
    // this phase exists to protect.
    //
    // So this phase does not derive anything. It runs to the connection's own
    // total deadline, which is already ticking from the start of the request
    // (`totalTimer` above) and is the only bound left that still means
    // something once a prompt is large enough that prefill could plausibly
    // take a while.
    //
    // `firstTokenMs` is deliberately not consulted. The total timer starts
    // when the request does and this one starts only after headers, so the
    // total fires first whatever `firstTokenMs` holds — a configured value
    // could never change a single request. Reading it here would imply
    // otherwise, and Settings no longer offers a row for it for the same
    // reason. The field stays in `ConnectionTimeoutsV2` so existing documents
    // keep parsing; to give a slow prompt more room, raise the total.
    //
    // This phase's message below is therefore effectively unreachable in
    // production, kept only so a caller cancellation or a future narrower
    // signal still has a typed phase to report against.
    //
    // Accepted tradeoff (raised in review, not covered): a server that dies
    // after sending headers is no longer detected quickly — it consumes the
    // whole total deadline before this program notices. That is the
    // deliberate price of never aborting legitimate prefill: the error this
    // phase can make is asymmetric, and a late report only delays finding out
    // about a server that was never going to answer, while an early one
    // destroys minutes of real work.
    setPhaseTimer(
      runtime.timeouts.totalMs,
      "Model server did not produce stream activity before the configured deadline.",
      "provider-first-token"
    );
    const decoder = new TextDecoder();
    let rawBytes = 0;
    let firstActivity = true;
    const reader = response.body.getReader();
    // Sized to this request: no probabilities asked for keeps today's flat
    // 1 MiB cap; probabilities asked for gets a budget derived from
    // maxTokens alone (provider-sse-probability-budget.ts) — an event past
    // that budget still fails loudly, exactly as an oversized event always
    // has. A captured record that is within this transport budget but still
    // too large to store is dropped by the storage layer instead
    // (server/story-node-token-probabilities.ts's attachTakeTokenProbabilities),
    // which is the layer that can actually see the whole record and decide.
    const maxEventBytes = maxSseEventBytesFor(
      settings.maxTokens,
      runtime.tokenProbabilities,
      MAX_SSE_EVENT_BYTES
    );
    const maxPartialEventBytes = maxEventBytes * EVENT_HEADROOM_MULTIPLIER;
    const maxQueuedEventMemoryBytes = maxEventBytes * EVENT_HEADROOM_MULTIPLIER;
    const events = new ProviderEventQueue(maxQueuedEventMemoryBytes);
    const parser = new BoundedProviderSseParser(maxEventBytes, maxPartialEventBytes);
    let terminalQueued = false;
    const enqueueParsedEvents = async (
      parsedEvents: readonly string[]
    ): Promise<boolean> => {
      for (const event of parsedEvents) {
        if (firstActivity && isActivityEvent(event)) {
          firstActivity = false;
          if (phaseTimer !== null) clearTimeout(phaseTimer);
          phaseTimer = null;
        }
        const terminal = isTerminalEvent(event);
        if (!await events.push(event, terminal)) return false;
        if (terminal) {
          terminalQueued = true;
          break;
        }
      }
      return true;
    };
    const pump = (async () => {
      try {
        let active = true;
        for (;;) {
          if (!firstActivity) {
            setPhaseTimer(
              runtime.timeouts.idleMs,
              "Model stream was idle beyond the configured deadline.",
              "provider-idle"
            );
          }
          const { done, value: chunk } = await reader.read();
          if (!firstActivity && phaseTimer !== null) {
            clearTimeout(phaseTimer);
            phaseTimer = null;
          }
          if (done) break;
          rawBytes += chunk.byteLength;
          if (rawBytes > MAX_RAW_RESPONSE_BYTES) throw responseTooLarge();
          active = await enqueueParsedEvents(
            parser.push(decoder.decode(chunk, { stream: true }))
          );
          if (!active) break;
          if (terminalQueued) break;
        }
        if (active && !terminalQueued) {
          active = await enqueueParsedEvents(parser.push(decoder.decode()));
        }
        if (active && !terminalQueued) {
          // An aborted request can end its body without an error. Bun 1.4
          // does this for a response that ends at connection close, such as
          // the HTTP/1.0 stream of KoboldCpp (issue #458). After a Stop or a
          // deadline of this request, the early end is that cancellation,
          // not a provider failure. Give the abort reason to
          // `providerStreamFailure`, which classifies it.
          if (callerSignal.aborted) throw callerSignal.reason;
          if (combinedSignal.aborted) throw combinedSignal.reason;
          throw new ProviderError(
            "Model stream ended before its terminal event."
          );
        }
        if (active) providerTransportFinished?.();
        events.close();
      } catch (error) {
        events.fail(providerStreamFailure(
          error,
          deadlineState.failure,
          callerSignal,
          signal,
          secrets,
          redact
        ));
      } finally {
        clearTimeout(totalTimer);
        if (phaseTimer !== null) clearTimeout(phaseTimer);
        phaseTimer = null;
      }
    })();
    try {
      for (;;) {
        events.throwIfCancellationWins(signal);
        const next = await events.next();
        events.throwIfCancellationWins(signal);
        if (next.done) break;
        yield next.value;
      }
    } finally {
      events.cancel();
      await reader.cancel().catch(() => {});
      await pump;
    }
  } finally {
    clearTimeout(totalTimer);
    if (phaseTimer !== null) clearTimeout(phaseTimer);
  }
}

interface ProviderDeadline {
  readonly message: string;
  readonly timeout: TimeoutProvenance;
}

function providerDeadlineError(deadline: ProviderDeadline): ProviderError {
  return new ProviderError(deadline.message, null, "", {
    timeout: deadline.timeout
  });
}

function providerStreamFailure(
  error: unknown,
  deadlineFailure: ProviderDeadline | null,
  callerSignal: AbortSignal,
  transportSignal: AbortSignal,
  secrets: readonly string[],
  redact: (value: string, secrets: readonly string[]) => string
): unknown {
  // A provider-classified failure is already causal evidence. Preserve it
  // before reading cancellation state that can change while a buffered event
  // or redaction tail is in flight.
  if (error instanceof ProviderError) return error;
  if (callerSignal.aborted) return callerSignal.reason;
  if (deadlineFailure !== null) return providerDeadlineError(deadlineFailure);
  if (transportSignal.aborted) return transportSignal.reason;
  return new ProviderError(
    `Model stream failed: ${safeMessage(error, secrets, redact)}`
  );
}

async function boundedResponseText(response: Response): Promise<string> {
  if (response.body === null) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_ERROR_BODY_BYTES) throw responseTooLarge();
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

function safeMessage(
  error: unknown,
  secrets: readonly string[],
  redact: (value: string, secrets: readonly string[]) => string
): string {
  return redact(error instanceof Error ? error.message : String(error), secrets);
}

function responseTooLarge(): ProviderError {
  return new ProviderError("provider_response_too_large: model response exceeded a safety limit.");
}

interface QueuedProviderEvent {
  readonly value: string;
  readonly memoryBytes: number;
}

class ProviderEventQueue {
  private readonly values: Array<QueuedProviderEvent | undefined> = [];
  private head = 0;
  private queuedMemoryBytes = 0;
  private readonly waiters: Array<{
    readonly resolve: (result: IteratorResult<string>) => void;
    readonly reject: (error: unknown) => void;
  }> = [];
  private readonly capacityWaiters: Array<() => void> = [];
  private closed = false;
  private failed = false;
  private failure: unknown;
  private terminalQueued = false;

  constructor(
    private readonly maxQueuedEventMemoryBytes: number = MAX_QUEUED_EVENT_MEMORY_BYTES
  ) {}

  async push(value: string, terminal: boolean): Promise<boolean> {
    if (this.failed) throw this.failure;
    if (this.closed) return false;
    // Terminal evidence belongs to the provider as soon as parsing finds it.
    // Record it before capacity wait. A later Stop must drain queued deltas
    // to release that wait and receive the terminal event.
    if (terminal) this.terminalQueued = true;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter.resolve({ done: false, value });
      return true;
    }
    const memoryBytes = Math.max(1, value.length * 2);
    while (this.queuedMemoryBytes > 0
      && this.queuedMemoryBytes + memoryBytes
        > this.maxQueuedEventMemoryBytes) {
      await new Promise<void>((resolve) => {
        this.capacityWaiters.push(resolve);
      });
      if (this.failed) throw this.failure;
      if (this.closed) return false;
    }
    this.values.push({ value, memoryBytes });
    this.queuedMemoryBytes += memoryBytes;
    return true;
  }

  close(): void {
    if (this.closed || this.failed) return;
    this.closed = true;
    this.releaseCapacityWaiters();
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined });
    }
  }

  cancel(): void {
    if (this.closed || this.failed) return;
    this.closed = true;
    this.values.length = 0;
    this.head = 0;
    this.queuedMemoryBytes = 0;
    this.releaseCapacityWaiters();
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ done: true, value: undefined });
    }
  }

  fail(error: unknown): void {
    if (this.closed || this.failed) return;
    this.failed = true;
    this.failure = error;
    this.values.length = 0;
    this.head = 0;
    this.queuedMemoryBytes = 0;
    this.releaseCapacityWaiters();
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  async next(): Promise<IteratorResult<string>> {
    if (this.failed) throw this.failure;
    if (this.head < this.values.length) {
      const queued = this.values[this.head]!;
      this.values[this.head] = undefined;
      this.head += 1;
      this.queuedMemoryBytes -= queued.memoryBytes;
      if (this.head === this.values.length) {
        this.values.length = 0;
        this.head = 0;
      }
      this.releaseCapacityWaiters();
      return { done: false, value: queued.value };
    }
    if (this.closed) return { done: true, value: undefined };
    return await new Promise<IteratorResult<string>>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  /** Preserve recorded provider failure and terminal evidence before a later
   * caller cancellation. Cancellation can still discard ordinary deltas. */
  throwIfCancellationWins(signal: AbortSignal): void {
    if (this.failed) throw this.failure;
    if (!this.terminalQueued && signal.aborted) throw signal.reason;
  }

  private releaseCapacityWaiters(): void {
    for (const resolve of this.capacityWaiters.splice(0)) resolve();
  }
}

export class BoundedProviderSseParser {
  private lineParts: string[] = [];
  private readonly lineBlocks: string[] = [];
  private lineBytes = 0;
  private partialBytes = 0;
  private eventBytes = 0;
  private pendingEventLineEndingBytes = 0;
  private hasEventLine = false;
  private readonly dataLines: string[] = [];
  private eventCount = 0;
  private pendingCr = false;
  private pendingCrContinuesEvent = false;

  constructor(
    private readonly maxEventBytes: number = MAX_SSE_EVENT_BYTES,
    private readonly maxPartialEventBytes: number = MAX_PARTIAL_EVENT_BYTES
  ) {}

  push(chunk: string): readonly string[] {
    const events: string[] = [];
    let offset = 0;
    if (this.pendingCr) {
      this.pendingCr = false;
      if (chunk.startsWith("\n")) {
        if (this.pendingCrContinuesEvent) {
          this.pendingEventLineEndingBytes += 1;
          this.partialBytes += 1;
          this.requirePartialWithinLimit();
        }
        offset = 1;
      }
      this.pendingCrContinuesEvent = false;
    }
    while (offset < chunk.length) {
      let ending = offset;
      while (
        ending < chunk.length
        && chunk[ending] !== "\r"
        && chunk[ending] !== "\n"
      ) {
        ending += 1;
      }
      if (ending === chunk.length) {
        this.appendLinePart(chunk.slice(offset));
        break;
      }
      this.appendLinePart(chunk.slice(offset, ending));
      if (chunk[ending] === "\r") {
        if (chunk[ending + 1] === "\n") {
          this.finishLine(2, events);
          offset = ending + 2;
        } else {
          const continuesEvent = this.finishLine(1, events);
          offset = ending + 1;
          if (offset === chunk.length) {
            this.pendingCr = true;
            this.pendingCrContinuesEvent = continuesEvent;
          }
        }
      } else {
        this.finishLine(1, events);
        offset = ending + 1;
      }
    }
    return events;
  }

  private appendLinePart(value: string): void {
    if (value.length === 0) return;
    const bytes = Buffer.byteLength(value);
    this.lineBytes += bytes;
    this.partialBytes += bytes;
    this.requirePartialWithinLimit();
    this.lineParts.push(value);
    if (this.lineParts.length === 1_024) {
      this.lineBlocks.push(this.lineParts.join(""));
      this.lineParts = [];
    }
  }

  private finishLine(
    endingBytes: number,
    events: string[]
  ): boolean {
    const lineBytes = this.lineBytes;
    const line = this.takeLine();
    this.lineBytes = 0;
    if (line.length === 0) {
      this.eventCount += 1;
      if (this.eventCount > MAX_EVENT_COUNT) throw responseTooLarge();
      if (this.eventBytes > this.maxEventBytes) throw responseTooLarge();
      const data = this.dataLines.join("\n");
      if (data.length > 0) events.push(data);
      this.resetEvent();
      return false;
    }
    if (this.hasEventLine) {
      this.eventBytes += this.pendingEventLineEndingBytes;
    }
    this.eventBytes += lineBytes;
    if (this.eventBytes > this.maxEventBytes) throw responseTooLarge();
    this.hasEventLine = true;
    this.pendingEventLineEndingBytes = endingBytes;
    this.partialBytes += endingBytes;
    this.requirePartialWithinLimit();
    if (line.startsWith("data:")) {
      this.dataLines.push(line.slice(5).replace(/^ /u, ""));
    }
    return true;
  }

  private takeLine(): string {
    const tail = this.lineParts.join("");
    const line = this.lineBlocks.length === 0
      ? tail
      : [...this.lineBlocks, tail].join("");
    this.lineParts = [];
    this.lineBlocks.length = 0;
    return line;
  }

  private resetEvent(): void {
    this.lineBytes = 0;
    this.partialBytes = 0;
    this.eventBytes = 0;
    this.pendingEventLineEndingBytes = 0;
    this.hasEventLine = false;
    this.dataLines.length = 0;
  }

  private requirePartialWithinLimit(): void {
    if (this.partialBytes > this.maxPartialEventBytes) throw responseTooLarge();
  }
}
