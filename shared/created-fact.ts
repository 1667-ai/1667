import { EMPTY_FACT_DRAFT, factDraftOf, sameFactDraft } from "./fact-draft.js";
import { factMetadataOverrides } from "./fact-metadata.js";
import { normalizeFactName } from "./fact-name.js";
import { isFactEndState, type FactState } from "./fact-state.js";
import { parseFactMetadata } from "./fact-validation.js";
import type { FactInput, FactStateInput, StoryFact, StoryPayload } from "./types.js";

/** A reload after a lost response has no creation IDs. In that case accept
 * only a unique match among the entities that appeared after submission. */
export function createdFact(payload: StoryPayload, input: FactInput, known: ReadonlySet<string>): StoryFact | null {
  const ids = payload.createdFactIds;
  if (ids !== undefined) return payload.facts.find(fact => fact.id === ids[0]) ?? null;
  const matches = matchingCreatedFacts(payload, input, known);
  return matches.length === 1 ? matches[0]! : null;
}

/** Recovery must distinguish no match from multiple possible writes. */
export function matchingCreatedFacts(
  payload: StoryPayload, input: FactInput, known: ReadonlySet<string>
): StoryFact[] {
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
  return payload.facts.filter(fact =>
    !known.has(fact.id)
    && fact.sourcePartId === input.sourcePartId
    && (fact.states[0]?.anchorPartId ?? null) === (input.anchorPartId ?? null)
    && sameFactDraft(factDraftOf(fact), submitted));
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
