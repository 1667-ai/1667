import { factStateText, sameFactStateValue } from "./fact-state.js";
import type { StoryAggregateVersion } from "./story-aggregate-version.js";
import type { StoryFact, StoryPayload } from "./types.js";

export interface FactDependencyRequest {
  storyId: string;
  factId: string;
  stateId: string;
  /** A missing previous state means the edit added a new anchor. */
  previous: { anchorPartId: string | null; text: string | null } | null;
  expectedAggregateVersion: StoryAggregateVersion;
  /** A request without a token only counts parts and model calls. */
  planToken?: string;
}

export interface DependentPart {
  partId: string;
  partNumber: number;
  quote: string;
  textHash: string;
  updatedAt?: string;
}

export interface FactDependencyReport {
  planToken: string;
  partCount: number;
  requestCount: number;
  unchecked: number;
  findings: DependentPart[];
}

export interface FactChange {
  storyId: string;
  fact: StoryFact;
  stateId: string;
  previousStates: StoryFact["states"];
}

/** Compare only the Fact whose save the backend confirmed. A reload can
 * span multiple changes and cannot establish the immediately prior value. */
export function factChange(before: StoryPayload, after: StoryPayload, savedFactId: string): FactChange | null {
  if (before.id !== after.id || !after.aggregateVersion) return null;
  const old = before.facts.find(item => item.id === savedFactId);
  const fact = after.facts.find(item => item.id === savedFactId);
  if (!old || !fact || old === fact) return null;
  const states = new Map(old.states.map(state => [state.id, state]));
  const changed = fact.states.filter(state => {
    const prior = states.get(state.id);
    states.delete(state.id);
    return !prior || !sameFactStateValue(prior, state);
  });
  if (changed.length + states.size !== 1) return null;
  const stateId = (changed[0] ?? [...states.values()][0]!).id;
  return { storyId: after.id, fact, stateId, previousStates: old.states };
}

export function retainedFactChange(
  before: StoryPayload, after: StoryPayload, retained?: FactChange | null, savedFactId?: string | null
): FactChange | null {
  const change = savedFactId ? factChange(before, after, savedFactId) : null;
  const previous = change ?? retained;
  if (!previous) return null;
  // Only another confirmed State change replaces a different story's review.
  if (previous.storyId !== after.id) return previous;
  const fact = after.facts.find(item => item.id === previous.fact.id);
  if (!fact || !sameStates(previous.fact, fact)) return null;
  const refreshed = sameMatchInputs(previous.fact, fact) ? previous : { ...previous, fact };
  return changeCurrent(refreshed, after) ? refreshed : null;
}

function sameMatchInputs(a: StoryFact, b: StoryFact): boolean {
  return a.name === b.name && a.secondaryMode === b.secondaryMode
    && JSON.stringify(a.keys) === JSON.stringify(b.keys)
    && JSON.stringify(a.secondaryKeys) === JSON.stringify(b.secondaryKeys);
}

function sameStates(a: StoryFact, b: StoryFact): boolean {
  return a.states.length === b.states.length && a.states.every((state, index) => sameFactStateValue(state, b.states[index]!));
}

export function changeCurrent(change: FactChange, payload: StoryPayload): boolean {
  const fact = payload.facts.find(item => item.id === change.fact.id);
  const anchor = change.previousStates.find(state => state.id === change.stateId)?.anchorPartId;
  return change.storyId === payload.id && fact !== undefined
    && (!anchor || payload.nodes.some(node => node.id === anchor))
    && sameMatchInputs(change.fact, fact) && sameStates(change.fact, fact);
}

export function dependencyRequest(change: FactChange, payload: StoryPayload, planToken?: string): FactDependencyRequest {
  if (!changeCurrent(change, payload) || !payload.aggregateVersion) throw new Error("The Fact changed. Check it again.");
  const previous = change.previousStates.find(state => state.id === change.stateId);
  return {
    storyId: payload.id, factId: change.fact.id, stateId: change.stateId,
    previous: previous ? { anchorPartId: previous.anchorPartId ?? null, text: factStateText(previous) } : null,
    expectedAggregateVersion: payload.aggregateVersion, ...(planToken ? { planToken } : {})
  };
}

export function dependencySummary(report: FactDependencyReport): string {
  const checked = report.partCount - report.unchecked;
  return checked + (checked === 1 ? " part checked" : " parts checked")
    + (report.unchecked ? " · " + report.unchecked + " unchecked" : "");
}

export function dependencyPlanSummary(report: FactDependencyReport): string {
  const matched = report.partCount - report.unchecked;
  return matched + (matched === 1 ? " matching part" : " matching parts")
    + " across all story lines · " + report.requestCount + (report.requestCount === 1 ? " model request" : " model requests")
    + (report.unchecked ? " · " + report.unchecked + " unchecked" : "");
}
