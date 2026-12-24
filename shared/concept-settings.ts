import type { SettingsTextDraft } from "./settings-text-draft.js";
import { classifyHttpHost, validateSettingsEndpointUrl, SettingsFormatError } from "./settings-validation-scalars.js";
import { closedRecord, closedShape } from "./settings-wire-validation.js";

export interface ConceptSettings {
  readonly url: string;
  readonly enabled: boolean;
}

export function parseConceptSettings(value: unknown): ConceptSettings {
  const { url, enabled } = closedRecord(value, "Concept tags", closedShape(["url", "enabled"]));
  const endpoint = validateSettingsEndpointUrl(url, "Concept endpoint");
  if (new URL(endpoint).protocol === "http:" && classifyHttpHost(endpoint) !== "loopback") {
    throw new SettingsFormatError("Use HTTPS or a local loopback address for concept tags.");
  }
  if (typeof enabled !== "boolean") throw new SettingsFormatError("Invalid concept tag switch.");
  return { url: endpoint, enabled };
}

export function conceptSettingsError(settings: ConceptSettings | undefined): string | null {
  if (!settings) return null;
  try {
    parseConceptSettings(settings);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export function editConceptSettings(draft: SettingsTextDraft, input: string, enabled = false): SettingsTextDraft {
  if (!draft.document) return draft;
  const url = input.trim();
  const { concepts, ...document } = draft.document;
  if (!url) return concepts ? { ...draft, document } : draft;
  return { ...draft, document: { ...draft.document, concepts: { url, enabled } } };
}
