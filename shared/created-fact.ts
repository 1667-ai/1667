import { EMPTY_FACT_DRAFT, factDraftOf, sameFactDraft } from "./fact-draft.js";
import { factMetadataOverrides } from "./fact-metadata.js";
import { normalizeFactName } from "./fact-name.js";
import { firstFactText, isFactEndState, type FactState } from "./fact-state.js";
import { parseFactMetadata } from "./fact-validation.js";
import type { FactInput, FactStateInput, StoryFact, StoryPayload } from "./types.js";

/** A reload after a lost response has no creation IDs. In that case accept
 * only a unique match among the entities that appeared after submission. */
export function createdFact(payload: StoryPayload, input: FactInput, known: ReadonlySet<string>): StoryFact | null {
  const ids = payload.createdFactIds;
  if (ids !== undefined) return payload.facts.find(fact => fact.id === ids[0]) ?? null;
  const found = reconcileCreatedFact(payload, input, known);
  return found === "ambiguous" ? null : found;
}

/** A reload can show a new Fact after another window changed its settings.
 * A partial match blocks a retry but cannot identify the original write. */
export function reconcileCreatedFact(
  payload: StoryPayload, input: FactInput, known: ReadonlySet<string>
): StoryFact | "ambiguous" | null {
  const metadata = parseFactMetadata(input);
  const submitted = {
    ...EMPTY_FACT_DRAFT,
    ...factMetadataOverrides(metadata),
    activation: metadata.activation,
    keys: metadata.keys,
    name: normalizeFactName(input.name),
    tag: input.tag?.trim().normalize("NFC") || null,
    text: input.text.normalize("NFC"),
    budgetTokens: input.budgetTokens
  };
  const candidates = payload.facts.filter(fact =>
    !known.has(fact.id)
    && fact.name === submitted.name
    && fact.tag === submitted.tag
    && firstFactText(fact) === submitted.text);
  if (candidates.length === 0) return null;
  const matches = candidates.filter(fact =>
    fact.sourcePartId === input.sourcePartId
    && (fact.states[0]?.anchorPartId ?? null) === (input.anchorPartId ?? null)
    && sameFactDraft(factDraftOf(fact), submitted));
  return matches.length === 1 ? matches[0]! : "ambiguous";
}

export function createdFactState(
  payload: StoryPayload,
  factId: string,
  input: FactStateInput,
  known: ReadonlySet<string>
): FactState | undefined {
  const states = payload.facts.find(fact => fact.id === factId)?.states ?? [];
  if (payload.createdFactStateId !== undefined) {
    return states.find(state => state.id === payload.createdFactStateId);
  }
  const matches = states.filter(state =>
    !known.has(state.id)
    && (state.anchorPartId ?? null) === (input.anchorPartId ?? null)
    && (input.ends === true ? isFactEndState(state) : !isFactEndState(state) && state.text === input.text));
  return matches.length === 1 ? matches[0] : undefined;
}
