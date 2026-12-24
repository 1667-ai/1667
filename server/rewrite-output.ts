import { escapeRegExp } from "../shared/regex.js";

// "Copy the boundary, then output the marker" legitimately reads as "marker on
// its own line" — allow a short whitespace bridge, never other characters.
const CONTRACT_WHITESPACE_BRIDGE = 24;
export const REWRITE_ECHO_CONTEXT_CHARACTERS = 600;

/**
 * Bare-mode replies occasionally open or close with a run of the text adjacent
 * to the mark (live-tested small-model habit). Those characters already exist
 * in the story on both sides of the splice, so drop any exact overlap at either
 * end. Short overlaps are more likely replacement prose than echo — keep them.
 */
export function stripEchoedContext(replacement: string, before: string, after: string): string {
  const MIN_ECHO_CHARACTERS = 8;
  const beforeTail = before.slice(-REWRITE_ECHO_CONTEXT_CHARACTERS).trimEnd();
  const afterHead = after.slice(0, REWRITE_ECHO_CONTEXT_CHARACTERS).trimStart();
  let text = replacement;
  const head = longestBoundaryOverlap(beforeTail, text);
  if (head >= MIN_ECHO_CHARACTERS) text = text.slice(head).trimStart();
  const tail = longestBoundaryOverlap(reverse(afterHead), reverse(text));
  if (tail >= MIN_ECHO_CHARACTERS) text = text.slice(0, text.length - tail).trimEnd();
  return text;
}

/** Longest k where the end of `beforeText` equals the start of `candidate` —
 *  i.e. the candidate opens by re-copying text that ends at the boundary. */
export function longestBoundaryOverlap(beforeText: string, candidate: string): number {
  for (let k = Math.min(beforeText.length, candidate.length); k > 0; k--) {
    if (candidate.slice(0, k) === beforeText.slice(beforeText.length - k)) return k;
  }
  return 0;
}

/** Code-unit reversal: only used for symmetric equality checks, and keeping k
 *  in code units lets the caller slice the original string with it directly. */
function reverse(value: string): string {
  return value.split("").reverse().join("");
}

/** Streaming filter: remove a provider-echoed prefill and withhold the exact
 * right-edge contract so only replacement prose reaches the browser. The seams
 * themselves stay byte-exact, but their packaging is forgiven where live testing
 * showed models get it wrong while still proving the seam: an echo of MORE
 * preceding text than the anchor, a right anchor wrapped in the literal prompt
 * tag, and a right anchor whose end marker never arrives. */
export class AnchoredOutputFilter {
  private prefixBuffer = "";
  private prefixDecided: boolean;
  private suffixBuffer = "";
  private stopped = false;
  private readonly beforeTail: string;
  private readonly minimumEchoLength: number;
  private readonly preserveWordStart: boolean;
  private readonly contract: RegExp | null;
  private readonly trailingAnchor: RegExp | null;
  private readonly maxContractLength: number;
  matchedContract = false;
  matchedPrefix: boolean;

  constructor(
    private readonly echoedPrefix: string,
    rightAnchor: string,
    endMarker: string,
    private readonly requirePrefix = false,
    options: { beforeTail?: string; spaceAfterPrefix?: boolean; anchorWrapTag?: string } = {}
  ) {
    // The overlap rule needs text that ends exactly where the anchor ends;
    // anything else would misplace the boundary, so fall back to the anchor.
    this.beforeTail = options.beforeTail !== undefined && options.beforeTail.endsWith(echoedPrefix)
      ? options.beforeTail
      : echoedPrefix;
    this.minimumEchoLength = requirePrefix ? echoedPrefix.trimStart().length : echoedPrefix.length;
    this.preserveWordStart = !requirePrefix && options.spaceAfterPrefix === true && /[\p{L}\p{M}\p{N}]$/u.test(echoedPrefix);
    this.prefixDecided = this.minimumEchoLength === 0;
    this.matchedPrefix = !requirePrefix || this.prefixDecided;
    const bridge = rightAnchor.length > 0 ? CONTRACT_WHITESPACE_BRIDGE : 0;
    const wrapTag = options.anchorWrapTag !== undefined && rightAnchor.length > 0 ? options.anchorWrapTag : null;
    const anchorPattern = wrapTag === null
      ? escapeRegExp(rightAnchor)
      : `(?:<${escapeRegExp(wrapTag)}>\\s{0,8})?${escapeRegExp(rightAnchor)}(?:\\s{0,8}</${escapeRegExp(wrapTag)}>)?`;
    this.contract = endMarker.length === 0
      ? null
      : new RegExp(`${anchorPattern}\\s{0,${bridge}}${escapeRegExp(endMarker)}`);
    this.trailingAnchor = this.contract === null || rightAnchor.length === 0
      ? null
      : new RegExp(`${anchorPattern}$`);
    this.maxContractLength = rightAnchor.length + bridge + endMarker.length
      + (wrapTag === null ? 0 : 2 * (wrapTag.length + 3) + 16);
  }

  /** True only after the opening positively diverged from the required
   *  echo: the emitted stream is then unanchored model output, and no
   *  partial of it may replace the selection. An undecided opening — the
   *  stream ended while the echo was still buffering — is not a rejection;
   *  it emitted nothing. */
  get prefixRejected(): boolean {
    if (this.matchedPrefix) return false;
    // At a timeout the entire opening may still be in the suffix buffer.
    return this.prefixDecided || this.prefixLength(this.prefixBuffer + this.suffixBuffer, false) === 0;
  }

  push(delta: string): string {
    // Reserve the right boundary first. It can complete another repetition
    // of the left anchor, but it never belongs to the opening echo.
    const text = this.pushSuffix(delta);
    return this.pushPrefix(text, this.stopped);
  }

  finish(): string {
    return this.pushPrefix(this.flushSuffix(), true);
  }

  private pushPrefix(text: string, final: boolean): string {
    if (this.prefixDecided || (!final && text.length === 0)) return text;
    this.prefixBuffer += text;
    const length = this.prefixLength(this.prefixBuffer, final);
    if (length === undefined) return "";
    const visible = this.prefixBuffer.slice(length);
    this.prefixBuffer = "";
    this.prefixDecided = true;
    this.matchedPrefix = !this.requirePrefix || length > 0;
    return visible;
  }

  /** Undefined means the next chunk can still change the decision.
   *  An exact copy takes precedence over a longer overlap: the writer
   *  may have asked for the same phrase again. */
  private prefixLength(opening: string, final: boolean): number | undefined {
    const candidate = opening.trimStart();
    const padding = opening.length - candidate.length;
    // A provider can add whitespace before the verbatim copy. Preserve the
    // anchor's own indentation when checking for that copy.
    const exact = opening.indexOf(this.echoedPrefix);
    let length: number;
    if (exact >= 0 && exact <= padding) {
      length = exact + this.echoedPrefix.length;
    } else {
      const start = this.beforeTail.indexOf(candidate);
      // A match near the end cannot grow into a full anchor. Account for
      // any indentation that was already removed from the candidate.
      const remaining = this.beforeTail.length - start;
      if (!final && start >= 0 && remaining > candidate.length
        && remaining >= this.echoedPrefix.trimStart().length) return undefined;
      const overlap = longestBoundaryOverlap(this.beforeTail, candidate);
      if (overlap < this.minimumEchoLength) return 0;
      length = padding + overlap;
    }
    // "The" can start "Theater". A multiword copy is stronger evidence of
    // an echo, even when the model omits the space the splice supplies.
    if (this.preserveWordStart && !/\s/u.test(opening.slice(padding, length))) {
      // The next character can occupy two UTF-16 code units.
      if (!final && opening.length < length + 2) return undefined;
      if (/^[\p{L}\p{M}\p{N}]/u.test(opening.slice(length))) return 0;
    }
    return length;
  }

  private pushSuffix(text: string): string {
    if (this.stopped || text.length === 0) return "";
    if (this.contract === null) return text;
    this.suffixBuffer += text;
    const boundary = this.contract.exec(this.suffixBuffer);
    if (boundary !== null) {
      const visible = this.suffixBuffer.slice(0, boundary.index);
      this.suffixBuffer = "";
      this.stopped = true;
      this.matchedContract = true;
      return visible;
    }
    // Retain the longest possible partial contract so a match split across
    // stream chunks is never flushed as visible prose.
    const retained = Math.min(Math.max(0, this.maxContractLength - 1), this.suffixBuffer.length);
    const visible = this.suffixBuffer.slice(0, this.suffixBuffer.length - retained);
    this.suffixBuffer = this.suffixBuffer.slice(this.suffixBuffer.length - retained);
    return visible;
  }

  private flushSuffix(): string {
    if (this.stopped) return "";
    const pending = this.suffixBuffer;
    this.suffixBuffer = "";
    // The stream ended on the exact right boundary with no end marker after it.
    // The seam itself is verified — accept the output and cut at the echo.
    if (!this.matchedContract && this.trailingAnchor !== null) {
      const boundary = this.trailingAnchor.exec(pending.replace(/\s+$/u, ""));
      if (boundary !== null) {
        this.matchedContract = true;
        return pending.slice(0, boundary.index);
      }
    }
    return pending;
  }
}

