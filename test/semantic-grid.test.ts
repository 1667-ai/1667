import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { nodeStubPreviewText } from "../shared/node-stub.js";
import {
  MAX_GRID_GROUPS,
  createSemanticGrid,
  type SemanticGridFact,
  type SemanticGridLayout,
  type SemanticGridPart
} from "../shared/semantic-grid.js";

interface CorpusNode { key: string; parent: string | null; text: string }
interface CorpusStory { nodes: CorpusNode[]; bible: { facts: { name: string; keys: string[] }[] } }

const corpusFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "synthetic-vault", "corpus", "lantern.json.gz");
const story = JSON.parse(gunzipSync(readFileSync(corpusFile)).toString("utf8")) as CorpusStory;
// The vault builder makes every ninth Fact an "always" Fact: it has no job as a name here.
const facts: SemanticGridFact[] = story.bible.facts.filter((_, index) => index % 9 !== 0).map((fact) => ({ name: fact.name, keys: fact.keys }));
const parts: SemanticGridPart[] = story.nodes.map((node) => ({ id: node.key, text: nodeStubPreviewText(node.text.trimEnd()) }));

function chebyshev(layout: SemanticGridLayout, a: number, b: number): number {
  const first = layout.cells[a]!;
  const second = layout.cells[b]!;
  return Math.max(
    Math.abs((first % layout.columns) - (second % layout.columns)),
    Math.abs(Math.floor(first / layout.columns) - Math.floor(second / layout.columns))
  );
}

/** Sibling takes whose full texts share most of their words: the writer sees them as one take, rerolled. */
function nearCopyPairs(): [number, number][] {
  const words = story.nodes.map((node) => node.text.toLowerCase().match(/[\p{L}']{4,}/gu) ?? []);
  const documentFrequency = new Map<string, number>();
  for (const list of words) for (const word of new Set(list)) documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);
  const vectors = words.map((list) => {
    const vector = new Map<string, number>();
    for (const word of list) {
      const frequency = documentFrequency.get(word)!;
      if (frequency >= 2 && frequency <= story.nodes.length / 2) vector.set(word, (vector.get(word) ?? 0) + Math.log(story.nodes.length / frequency));
    }
    const norm = Math.sqrt([...vector.values()].reduce((sum, value) => sum + value * value, 0)) || 1;
    return new Map([...vector].map(([word, value]) => [word, value / norm] as const));
  });
  const children = new Map<string, number[]>();
  story.nodes.forEach((node, index) => children.set(node.parent ?? "", [...(children.get(node.parent ?? "") ?? []), index]));
  const pairs: [number, number][] = [];
  for (const siblings of children.values()) {
    for (let a = 0; a < siblings.length; a += 1) {
      for (let b = a + 1; b < siblings.length; b += 1) {
        let cosine = 0;
        for (const [word, value] of vectors[siblings[a]!]!) cosine += value * (vectors[siblings[b]!]!.get(word) ?? 0);
        if (cosine >= 0.5) pairs.push([siblings[a]!, siblings[b]!]);
      }
    }
  }
  return pairs;
}

test("semantic grid: a story of 755 parts reads as one map", () => {
  const layout = createSemanticGrid({ parts, facts, previous: null });

  assert.equal(new Set(layout.cells).size, parts.length, "each cell holds one part");
  for (const cell of layout.cells) assert.ok(cell >= 0 && cell < layout.columns * layout.rows);
  assert.ok(layout.columns > layout.rows, "the grid is wider than tall");
  assert.ok(layout.columns * layout.rows >= parts.length * 1.05, "free cells are left");

  const pairs = nearCopyPairs();
  assert.ok(pairs.length > 100, "the story has near-copy takes");
  const touching = pairs.filter(([a, b]) => chebyshev(layout, a, b) <= 1).length / pairs.length;
  assert.ok(touching >= 0.55, `near-copies touch: ${(touching * 100).toFixed(1)}%`);

  const names = layout.groups.map((group) => group.name);
  assert.equal(new Set(names).size, names.length, "group names are unique");
  assert.ok(layout.groups.length >= 3 && layout.groups.length <= MAX_GRID_GROUPS);
  const factNames = facts.map((fact) => fact.name);
  assert.ok(names.filter((name) => factNames.some((fact) => name.includes(fact))).length >= 2, `groups are named by Facts: ${names.join(", ")}`);
  assert.deepEqual(layout.groups.map((group) => group.size), [...layout.groups.map((group) => group.size)].sort((a, b) => b - a));
  assert.equal(layout.groups.reduce((sum, group) => sum + group.size, 0), parts.length);
  for (const title of layout.titles) assert.ok(title.length > 0 && [...title].length <= 24);

  const again = createSemanticGrid({ parts, facts, previous: null });
  assert.deepEqual([...again.cells], [...layout.cells], "the layout repeats");
});

test("semantic grid: one new take leaves the other tiles in place", () => {
  const before = createSemanticGrid({ parts: parts.slice(0, -1), facts, previous: null });
  const after = createSemanticGrid({ parts, facts, previous: before });

  let near = 0;
  for (let index = 0; index < before.ids.length; index += 1) {
    const from = before.cells[index]!;
    const to = after.cells[index]!;
    const moved = Math.max(Math.abs((from % before.columns) - (to % after.columns)), Math.abs(Math.floor(from / before.columns) - Math.floor(to / after.columns)));
    if (moved <= 1) near += 1;
  }
  assert.ok(near / before.ids.length >= 0.85, `${near} of ${before.ids.length} tiles stayed`);
  assert.equal(new Set(after.cells).size, parts.length);
  assert.deepEqual(after.groups.map((group) => group.name), before.groups.map((group) => group.name), "group names stay");
  assert.equal(after.titles[0], before.titles[0], "a known tile keeps its title");
});

test("semantic grid: a new Fact names its group and leaves the tiles in place", () => {
  const before = createSemanticGrid({ parts, facts: [], previous: null });
  const after = createSemanticGrid({ parts, facts, previous: before });

  assert.deepEqual([...after.cells], [...before.cells], "no tile moves");
  const factNames = facts.map((fact) => fact.name);
  const named = (layout: SemanticGridLayout): number => layout.groups.filter((group) => factNames.some((name) => group.name.includes(name))).length;
  assert.equal(named(before), 0);
  assert.ok(named(after) >= 2, `groups are named by Facts: ${after.groups.map((group) => group.name).join(", ")}`);
});

test("semantic grid: odd input gives a valid layout", () => {
  const take = (texts: string[]): SemanticGridPart[] => texts.map((text, index) => ({ id: `part-${index}`, text }));
  const sentence = "Maren lit the lantern and walked to the market";
  const cases: [string, SemanticGridPart[], SemanticGridFact[]][] = [
    ["no parts", [], []],
    ["one part", take([sentence]), []],
    ["twenty parts", take(Array.from({ length: 20 }, (_, index) => `${sentence} ${index % 4}`)), []],
    ["empty text", take(Array(30).fill("")), []],
    ["punctuation only", take(Array.from({ length: 30 }, (_, index) => "…!?—".repeat(1 + (index % 3)))), []],
    ["all texts equal", take(Array(40).fill(sentence)), []],
    ["300 identical takes", take(Array(300).fill(sentence)), [{ name: "Maren", keys: ["Maren"] }]],
    ["astral characters", take(Array.from({ length: 40 }, (_, index) => `😀𝒳 lantern ${index % 5} 𠮷野家 ${"🏮".repeat(index % 4)}`)), []],
    ["regex Fact keys", take(Array.from({ length: 40 }, (_, index) => `${sentence} ${index % 7}`)), [
      { name: "Maren", keys: ["/mar+en/i", "/(/"] },
      { name: "Lantern", keys: ["  ", "lantern"] },
      { name: "No keys", keys: [] }
    ]]
  ];
  for (const [label, input, inputFacts] of cases) {
    const layout = createSemanticGrid({ parts: input, facts: inputFacts, previous: null });
    assert.equal(layout.cells.length, input.length, label);
    assert.equal(new Set(layout.cells).size, input.length, label);
    for (const cell of layout.cells) assert.ok(cell >= 0 && cell < layout.columns * layout.rows, label);
    assert.ok(layout.groups.length <= MAX_GRID_GROUPS, label);
    assert.equal(layout.groups.reduce((sum, group) => sum + group.size, 0), input.length, label);
    for (const group of layout.groupOf) assert.ok(group < layout.groups.length, label);
    assert.equal(new Set(layout.groups.map((group) => group.name)).size, layout.groups.length, label);
    for (const value of [...layout.x, ...layout.y]) assert.ok(Number.isFinite(value), label);
    structuredClone(layout);
  }

  const known = createSemanticGrid({ parts: take(Array.from({ length: 40 }, (_, index) => `${sentence} ${index}`)), facts: [], previous: null });
  const unrelated = createSemanticGrid({
    parts: take(Array.from({ length: 40 }, (_, index) => `A different tale ${index}`)).map((part) => ({ ...part, id: `new-${part.id}` })),
    facts: [],
    previous: known
  });
  assert.equal(new Set(unrelated.cells).size, 40, "a previous layout whose ids are all gone");
});
