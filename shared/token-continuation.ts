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
  const { connection, model } = selectSettingsRoute(view.document, "prose");
  return tokenPrefillRefusal(connection.preset, model.capabilities.assistantPrefill !== "unsupported");
}

export function tokenSelectionRefusal(
  record: TokenProbabilityRecord, index: number, row: TokenProbabilityAlternativeRow | undefined
): string | null {
  const step = record.steps[index];
  if (!step?.token) return "This step has no text to replace.";
  if (!row) return "This step has no complete alternatives.";
  if (row.kind === "collapsed") return "Expand the list to select a token.";
  if (row.sampled || row.token === step.token) return "Select a different token.";
  if (!row.token || /�|<0x[0-9a-f]{2}>/iu.test(row.token)) return "Select a complete token.";
  if (tokenProbabilitySpan(record, index).start === 0 && !row.token.trim()) return "Select a token with text.";
  return null;
}

/** Rebuild the prefix from the stored record. Never use client text as prose. */
export function alternativePrefix(text: string, record: TokenProbabilityRecord, choice: TokenAlternative): string | null {
  const step = record.steps[choice.tokenIndex];
  if (!step || !text.startsWith(record.steps.map((entry) => entry.token).join(""), record.textOffset)) return null;
  const selected = tokenProbabilityAlternativeRows(step, true)
    .find((row) => row.kind === "alternative" && row.index === choice.alternativeIndex);
  if (selected?.kind !== "alternative" || selected.token !== choice.token
    || tokenSelectionRefusal(record, choice.tokenIndex, selected) !== null) return null;
  const { start } = tokenProbabilitySpan(record, choice.tokenIndex);
  return text.slice(0, start) + selected.token;
}
