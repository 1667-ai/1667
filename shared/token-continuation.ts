import { selectSettingsRoute } from "./settings-route.js";
import type { SettingsPresetV2, SettingsView } from "./settings-v2-types.js";
import type { TokenProbabilityRecord } from "./token-probabilities.js";
import {
  tokenProbabilityAlternativeRows, tokenProbabilitySpan, type TokenProbabilityAlternativeRow
} from "./token-probabilities-model.js";

/** The index belongs to the provider's list, before the viewer groups low probabilities. */
export interface TokenAlternative {
  readonly sourceId: string;
  readonly tokenIndex: number;
  readonly alternativeIndex: number;
  readonly token: string;
}

/** Some providers end the list with a zero-width stop token. Do not offer
 * it as prose. Keep every other index identical to the stored record. */
export function visibleTokenRecord(record: TokenProbabilityRecord): TokenProbabilityRecord | null {
  const end = record.steps.findLastIndex((step) => step.token.length > 0) + 1;
  if (!end) return null;
  return end === record.steps.length ? record : { ...record, steps: record.steps.slice(0, end) };
}

export const STALE_TOKEN_RECORD = "The token probabilities no longer match this take.";

export function tokenRecordMatches(record: TokenProbabilityRecord, text: string): boolean {
  return text.startsWith(record.steps.map((entry) => entry.token).join(""), record.textOffset);
}

export function tokenRows(record: TokenProbabilityRecord, index: number, expanded: boolean) {
  const step = record.steps[index];
  if (!step) return [];
  // Only an edge of the recorded segment can have lost whitespace on save.
  const first = index === 0 && record.textOffset === 0;
  const last = index === record.steps.length - 1;
  return tokenProbabilityAlternativeRows(step, expanded, first ? last ? "both" : "start" : last ? "end" : "neither");
}

export function tokenPrefillRefusal(preset: SettingsPresetV2, supported: boolean): string | null {
  switch (preset) {
    case "llama-cpp": return supported ? null : "Assistant prefill is unavailable for this model.";
    case "openai":
    case "chatgpt-plan": return "OpenAI does not support assistant prefill here.";
    case "anthropic":
    case "claude-plan": return "Anthropic does not support assistant prefill here.";
    case "openrouter":
    case "koboldcpp": return "Assistant prefill has not been verified for this provider.";
    case "lm-studio": return "Token continuation is unavailable for LM Studio.";
    default: return "Select a llama.cpp model to continue from a token.";
  }
}

export function tokenRouteRefusal(view: SettingsView): string | null {
  if (view.dataFormat !== 2) return "This settings format does not support token continuation.";
  if (view.effectiveProseTokenRefusal !== undefined) return view.effectiveProseTokenRefusal;
  if (view.pendingRevision !== null) return "Cannot check the active prose model during activation.";
  const { connection, model } = selectSettingsRoute(view.document, "prose");
  return tokenPrefillRefusal(connection.preset, model.capabilities.assistantPrefill !== "unsupported")
    ?? "Update the server to continue from a token.";
}

function incompleteToken(token: string): boolean {
  if (!token || /�|<0x[0-9a-f]{2}>/iu.test(token)) return true;
  // Older OpenAI captures can spell a byte fragment as \xe7\xab.
  // Keep literal escape sequences that encode complete text.
  for (const [sequence] of token.matchAll(/(?:\\x[0-9a-f]{2})+/giu)) {
    const bytes = sequence.split(/\\x/iu).slice(1).map((hex) => Number.parseInt(hex, 16));
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
    } catch {
      return true;
    }
  }
  return false;
}

export function tokenSelectionRefusal(
  record: TokenProbabilityRecord, index: number, row: TokenProbabilityAlternativeRow | undefined
): string | null {
  const step = record.steps[index];
  if (!step?.token) return "This step has no text to replace.";
  if (!row) return "This step has no complete alternatives.";
  if (row.kind === "collapsed") return "Expand the list to select a token.";
  // An old record can identify a fragment or a removed stop by its
  // probability. Allow legitimate whitespace trimming at either boundary.
  const matches = step.alternatives.filter((item) => item.logprob === step.logprob);
  const possiblyMerged = (index === record.steps.length - 1 && matches.length === 1)
    || matches.some(({ token }) => incompleteToken(token) || (token.length < step.token.length && step.token.endsWith(token)));
  // An old record can keep empty fragments before its first word. The
  // offset accounts for them when the whole sample matches and more prose
  // follows. A final match can still belong to a removed stop.
  const afterEmpty = record.steps[index - 1]?.token === "";
  const verifiedFirst = afterEmpty && record.textOffset > 0 && index < record.steps.length - 1
    && matches.some((item) => item.token === step.token)
    && record.steps.findIndex((entry) => entry.token !== "") === index;
  if ((afterEmpty && !verifiedFirst) || incompleteToken(step.token)
    || (possiblyMerged && !tokenRows(record, index, true).some((candidate) =>
      candidate.kind === "alternative" && candidate.sampled && candidate.logprob === step.logprob))) {
    return "Cannot verify a complete sampled token at this position.";
  }
  if (row.sampled || (row.token === step.token && step.alternatives.findIndex((alt) => alt.token === row.token) !== row.index)) {
    return "Select a different token.";
  }
  // A stored record contains strings only. Keep literal spaces selectable.
  // Only capture has the raw bytes to distinguish a truncated UTF-8 suffix.
  if (incompleteToken(row.token)) return "Select a complete token.";
  return null;
}

/** Rebuild the prefix from the stored record. Never use client text as prose. */
export function alternativePrefix(text: string, record: TokenProbabilityRecord, choice: TokenAlternative): string | null {
  if (!tokenRecordMatches(record, text)) return null;
  const visible = visibleTokenRecord(record);
  if (!visible) return null;
  const selected = tokenRows(visible, choice.tokenIndex, true)
    .find((row) => row.kind === "alternative" && row.index === choice.alternativeIndex);
  if (selected?.kind !== "alternative" || selected.token !== choice.token
    || tokenSelectionRefusal(visible, choice.tokenIndex, selected) !== null) return null;
  const { start } = tokenProbabilitySpan(record, choice.tokenIndex);
  return text.slice(0, start) + selected.token;
}
