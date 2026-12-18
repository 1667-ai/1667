import { boundedSegment, literalFactKeyMatches } from "./fact-scan.js";
import { splitRegexKey } from "./fact-keys.js";
import { compileFactPattern, factPatternMatches, type FactPattern, type FactPatternBudget } from "./fact-pattern.js";
import type { SemanticGridFact } from "./semantic-grid.js";

const MAX_FACTS = 256;
const PATTERN_STEPS_PER_PART = 20_000;

export interface GridFactHits {
  readonly facts: readonly SemanticGridFact[];
  /** parts * facts, row-major: 1 when the part mentions the Fact. */
  readonly hit: Uint8Array;
  /** Parts that mention each Fact. */
  readonly total: Int32Array;
}

interface KeyMatcher { readonly literal: string | null; readonly pattern: FactPattern | null }

function compileKey(key: string): KeyMatcher | null {
  const split = splitRegexKey(key);
  if (split === null) return key.trim().length > 0 ? { literal: key, pattern: null } : null;
  try {
    return { literal: null, pattern: compileFactPattern(split.source, split.flags) };
  } catch {
    // An invalid pattern names nothing; the Fact editor reports it elsewhere.
    return null;
  }
}

/** Which parts mention which Facts, by the same key rules Fact activation uses. */
export function scanGridFactHits(texts: readonly string[], allFacts: readonly SemanticGridFact[]): GridFactHits {
  const facts = allFacts.filter((fact) => fact.name.trim().length > 0 && fact.keys.some((key) => key.trim().length > 0)).slice(0, MAX_FACTS);
  const matchers = facts.map((fact) => fact.keys.map(compileKey).filter((matcher): matcher is KeyMatcher => matcher !== null));
  const count = texts.length;
  const hit = new Uint8Array(count * facts.length);
  const total = new Int32Array(facts.length);
  if (facts.length === 0) return { facts, hit, total };
  for (let part = 0; part < count; part += 1) {
    const segment = boundedSegment([texts[part]!]);
    if (segment === null) continue;
    for (let fact = 0; fact < facts.length; fact += 1) {
      const budget: FactPatternBudget = { steps: PATTERN_STEPS_PER_PART, exhausted: false };
      const matched = matchers[fact]!.some((matcher) => matcher.pattern === null
        ? literalFactKeyMatches(segment, matcher.literal!)
        : factPatternMatches(matcher.pattern, segment.text, budget, segment.before));
      if (matched) { hit[part * facts.length + fact] = 1; total[fact]! += 1; }
    }
  }
  return { facts, hit, total };
}
