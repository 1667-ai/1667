import { advisorDescriptionError } from "./story-advisors.js";
import { canonicalJson } from "./canonical-json-core.js";
import {
  SettingsFormatError,
  requireBoundedSettingsString
} from "./settings-validation-scalars.js";
import { closedRecord, closedShape } from "./settings-wire-validation.js";
import { hasUnpairedSurrogate } from "./unicode.js";
import { MAX_WRITING_OBJECT_BYTES } from "./settings-v5-limits.js";
import {
  WRITING_PROMPT_FIELD_DEFINITIONS,
  REQUIRED_WRITING_FIELDS,
  type WritingPromptSettings
} from "./settings-v5-writing.js";

const WRITING = closedShape(REQUIRED_WRITING_FIELDS, ["advisorDescriptions"]);

export function parseWritingPromptSettings(
  value: unknown,
  label = "settings document.writing"
): WritingPromptSettings {
  const writing = closedRecord(value, label, WRITING);
  const parsed = {} as { -readonly [Field in keyof WritingPromptSettings]: string };
  for (const definition of WRITING_PROMPT_FIELD_DEFINITIONS) {
    const fieldLabel = `${label}.${definition.field}`;
    const fieldValue = writing[definition.field];
    if (definition.field === "advisorDescriptions" && !Object.hasOwn(writing, definition.field)) continue;
    if (typeof fieldValue !== "string") {
      throw new SettingsFormatError(`${fieldLabel} must be a string`);
    }
    if (hasUnpairedSurrogate(fieldValue)) {
      throw new SettingsFormatError(`${fieldLabel} has an unpaired Unicode surrogate`);
    }
    if (definition.field === "advisorDescriptions") {
      const error = advisorDescriptionError(fieldValue);
      if (error !== null) throw new SettingsFormatError(error);
    }
    parsed[definition.field] = requireBoundedSettingsString(
      fieldValue,
      fieldLabel,
      definition.maxScalars
    );
  }
  const settings: WritingPromptSettings = parsed;
  assertWritingObjectBudget(settings, label);
  return settings;
}

export function assertWritingObjectBudget(
  writing: WritingPromptSettings,
  label = "settings document.writing"
): void {
  const bytes = new TextEncoder().encode(canonicalJson(writing)).byteLength;
  if (bytes > MAX_WRITING_OBJECT_BYTES) {
    throw new SettingsFormatError(
      `${label} exceeds its ${MAX_WRITING_OBJECT_BYTES}-byte canonical JSON limit`
    );
  }
}
