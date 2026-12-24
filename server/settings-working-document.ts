import type { SettingsDocumentV5, SettingsStateV5 } from "../shared/settings-v5-types.js";
import { writingPromptSettingsFromAuthorBrief } from "../shared/settings-v5-writing.js";
import { settingsStateRelation } from "./settings-state-validation.js";
import type { SettingsStateSlot } from "./settings-state-slot.js";
import { effectiveSettingsStateRevision } from "./settings-state-validation.js";
import type { WritingPromptSettings } from "../shared/settings-v5-writing.js";

export function shownSettingsDocumentV5(state: SettingsStateV5): SettingsDocumentV5 {
  const pendingRevision = settingsStateRelation(state) === "committed"
    ? null
    : state.pendingRevision;
  const revision = pendingRevision === null
    ? effectiveSettingsStateRevision(state)
    : pendingRevision;
  return state.documents[String(revision)]!;
}

export function activeWritingFromSlot(slot: SettingsStateSlot): WritingPromptSettings {
  if (slot.kind === "v5") {
    const revision = effectiveSettingsStateRevision(slot.state);
    return slot.state.documents[String(revision)]!.writing;
  }
  if (slot.kind === "v4") {
    const revision = effectiveSettingsStateRevision(slot.state);
    return writingPromptSettingsFromAuthorBrief(
      slot.state.documents[String(revision)]!.writing.defaultAuthorBrief
    );
  }
  if (slot.kind === "v3") {
    const revision = effectiveSettingsStateRevision(slot.state);
    return writingPromptSettingsFromAuthorBrief(
      slot.state.documents[String(revision)]!.writing.defaultAuthorBrief
    );
  }
  const revision = effectiveSettingsStateRevision(slot.state);
  return writingPromptSettingsFromAuthorBrief(
    slot.state.documents[String(revision)]!.writing.defaultAuthorBrief
  );
}
