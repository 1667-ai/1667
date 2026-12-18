// Generates the synthetic 1667 corpus: one gzipped JSON tree per story, text
// from Claude Haiku 5.5 (or placeholder text with --offline). The builder in
// the folder above turns these trees into a project. A manual tool: it needs
// an Anthropic API key, costs money, and never runs in CI.
//
//   node generate-corpus.mjs [--out <directory>] [--offline] [--only id,id] [--concurrency 16]

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { Llm, RequestFailure } from "./llm.mjs";
import {
  askAlternatives, askBible, askChapterParts, askChapters, askChoices,
  askDirections, askFork, askTurns, bibleText
} from "./prompts.mjs";
import { STORIES } from "./story-specs.mjs";
import { distribute, integerBetween, nearCopy, pick, seededRandom } from "./text-utils.mjs";

const HINTS = [
  "a character makes the opposite choice", "the plan fails badly", "a stranger arrives with news",
  "skip forward one week", "the tone turns comic", "a secret comes out early",
  "someone dies who did not die before", "the weather changes everything", "a romance starts",
  "the antagonist wins this round", "it was a dream, or was it", "a letter changes the plan",
  "the point of view moves to another character", "an accident", "a darker version of the scene",
  "the writer tries a gentler version", "two characters swap roles", "a flashback interrupts"
];
const ANGLE_TONES = ["tender", "terse", "ominous", "funny", "lyrical", "plain", "frantic", "cold", "hopeful", "bitter"];
const ANGLE_FOCI = ["dialogue first", "one small object", "the body", "the weather", "an inner thought", "a sound"];

class Corpus {
  constructor(spec) {
    this.spec = spec;
    this.nodes = [];
    this.byKey = new Map();
    this.chapters = [];
    this.branches = [];
    this.notes = [];
    this.takeCounts = new Map();
  }

  /** A fresh suffix for another sibling take of `key`. */
  nextTake(key) {
    const next = this.takeCounts.get(key) ?? 0;
    this.takeCounts.set(key, next + 1);
    return next;
  }

  add(node) {
    if (this.byKey.has(node.key)) throw new Error(`duplicate key ${node.key}`);
    this.byKey.set(node.key, node);
    this.nodes.push(node);
    return node;
  }

  /** The last `count` texts of the line that ends at `key`. */
  context(key, count) {
    const texts = [];
    for (let cursor = this.byKey.get(key); cursor && texts.length < count; cursor = this.byKey.get(cursor.parent)) {
      texts.unshift(cursor.text);
    }
    return texts;
  }

  toJSON() {
    return {
      id: this.spec.id, title: this.spec.title, spec: this.spec, bible: this.bible,
      firstChapterTitle: this.firstChapterTitle ?? null, chapters: this.chapters,
      nodes: this.nodes, branches: this.branches, mainEnd: this.mainEnd ?? null,
      tavern: this.tavern ?? null, notes: this.notes
    };
  }
}

function chunk(values, size) {
  const out = [];
  for (let index = 0; index < values.length; index += size) out.push(values.slice(index, index + size));
  return out;
}

async function chapterWithSplit(llm, spec, bibleValue, chapters, index, count, previousText = null) {
  try {
    return await askChapterParts(llm, spec, bibleValue, chapters, index, count, previousText);
  } catch (error) {
    if (!(error instanceof RequestFailure) || count < 6) throw error;
    const first = await chapterWithSplit(llm, spec, bibleValue, chapters, index, Math.floor(count / 2), previousText);
    const rest = await chapterWithSplit(llm, spec, bibleValue, chapters, index, count - first.length, first.at(-1) ?? previousText);
    return [...first, ...rest];
  }
}

async function mainLine(llm, corpus, random) {
  const { spec } = corpus;
  corpus.bible = await askBible(llm, spec);
  const bibleValue = bibleText(corpus.bible);
  const chapterCount = Math.max(1, Math.round(spec.main / spec.chapterParts));
  const chapters = await askChapters(llm, spec, corpus.bible, chapterCount);
  const counts = distribute(spec.main, chapters.length, random);
  const parts = await Promise.all(chapters.map((_, index) =>
    chapterWithSplit(llm, spec, bibleValue, chapters, index, counts[index])));
  let parent = null;
  let index = 0;
  parts.forEach((chapterParts, chapter) => {
    if (chapter === 0) corpus.firstChapterTitle = chapters[0].title;
    else if (parent !== null) corpus.chapters.push({ afterKey: parent, title: chapters[chapter].title, summary: chapters[chapter].summary });
    for (const text of chapterParts) {
      const key = `m${index++}`;
      corpus.add({ key, parent, text, kind: "main", chapter });
      parent = key;
    }
  });
  corpus.mainEnd = parent;
  corpus.chapterList = chapters;
  return bibleValue;
}

async function addFork(llm, corpus, bibleValue, pointKey, hint, length, level) {
  const point = corpus.byKey.get(pointKey);
  const chapter = corpus.chapterList?.[point.chapter ?? 0];
  const factNames = (corpus.bible.facts ?? []).map((fact) => fact.name);
  const fork = await askFork(llm, corpus.spec, bibleValue, chapter ? `${chapter.title} — ${chapter.summary}` : "",
    corpus.context(pointKey, 3), hint, length, factNames);
  const id = corpus.branches.length;
  let parent = pointKey;
  const keys = [];
  fork.parts.filter((text) => text.trim().length > 0).forEach((text, index) => {
    const key = `f${id}.${index}`;
    corpus.add({ key, parent, text, kind: "fork", chapter: point.chapter, instruction: index === 0 ? fork.instruction : "" });
    keys.push(key);
    parent = key;
  });
  if (keys.length === 0) return null;
  const branch = { id, from: pointKey, keys, label: fork.label, instruction: fork.instruction, level,
    stateChange: fork.stateChange.factName.length > 0 ? fork.stateChange : null };
  corpus.branches.push(branch);
  return branch;
}

async function forks(llm, corpus, bibleValue, random) {
  const { spec } = corpus;
  if (spec.forks === undefined) return;
  const mainKeys = corpus.nodes.filter((node) => node.kind === "main").map((node) => node.key);
  const candidates = mainKeys.slice(0, Math.max(1, mainKeys.length - 2));
  let previous = await Promise.all(Array.from({ length: spec.forks.count }, () =>
    addFork(llm, corpus, bibleValue, pick(random, candidates), pick(random, HINTS), integerBetween(random, spec.forks.len), 1)));
  for (let level = 2; level <= spec.forks.nest + 1; level += 1) {
    const parents = previous.filter((branch) => branch !== null && branch.keys.length >= 3 && random() < spec.forks.nestP);
    const short = [Math.max(2, Math.floor(spec.forks.len[0] / 2)), Math.max(3, Math.floor(spec.forks.len[1] / 2))];
    previous = await Promise.all(parents.map((branch) =>
      addFork(llm, corpus, bibleValue, pick(random, branch.keys.slice(0, -1)), pick(random, HINTS), integerBetween(random, short), level)));
  }
}

/** Add `count` sibling takes for each original key, batched into requests. */
async function alternatives(llm, corpus, bibleValue, originals, counts, mode, kind, perRequest) {
  const items = originals.map((key, index) => ({ key, count: counts[index] }));
  const groups = chunk(items, perRequest);
  const results = await Promise.all(groups.map((group) => {
    const most = Math.max(...group.map((item) => item.count));
    const items = group.map(({ key }) => {
      const node = corpus.byKey.get(key);
      return { context: node.parent === null ? null : corpus.byKey.get(node.parent).text, original: node.text };
    });
    // A malformed or cut-off answer for a batch is retried one item at a time.
    return askAlternatives(llm, corpus.spec, bibleValue, items, most, mode)
      .catch(async (error) => {
        if (!(error instanceof RequestFailure) || items.length === 1) throw error;
        return (await Promise.all(items.map((item) => askAlternatives(llm, corpus.spec, bibleValue, [item], most, mode)))).map((takes) => takes[0]);
      })
      .then((takes) => ({ group, takes }));
  }));
  for (const { group, takes } of results) {
    group.forEach(({ key, count }, index) => {
      const node = corpus.byKey.get(key);
      takes[index].slice(0, count).forEach((text) => {
        corpus.add({ key: `${kind}:${key}:${corpus.nextTake(key)}`, parent: node.parent, text, kind, chapter: node.chapter, of: key });
      });
    });
  }
}

async function retakesAndEdits(llm, corpus, bibleValue, random) {
  const { spec } = corpus;
  const prose = () => corpus.nodes.filter((node) => node.kind === "main" || node.kind === "fork");
  for (const [setting, mode, kind] of [[spec.retakes, "alt", "retake"], [spec.rerolls, "reroll", "reroll"]]) {
    if (setting === undefined) continue;
    const chosen = prose().filter(() => random() < setting.p).map((node) => node.key);
    await alternatives(llm, corpus, bibleValue, chosen, chosen.map(() => integerBetween(random, setting.n)), mode, kind, 5);
  }
  if (spec.edits !== undefined) {
    const sources = corpus.nodes.filter((node) => node.kind !== "edit" && random() < spec.edits.p);
    for (const source of sources) {
      const copies = integerBetween(random, spec.edits.n ?? [1, 1]);
      for (let copy = 0; copy < copies; copy += 1) {
        corpus.add({ key: `edit:${source.key}:${corpus.nextTake(source.key)}`, parent: source.parent, text: nearCopy(source.text, random),
          kind: "edit", chapter: source.chapter, of: source.key });
      }
    }
  }
}

function anglesFor(random, count) {
  return Array.from({ length: count }, () => `${pick(random, ANGLE_TONES)}, ${pick(random, ANGLE_FOCI)}`);
}

async function wideFeatures(llm, corpus, bibleValue, random) {
  const { wide } = corpus.spec;
  if (wide === undefined) return;
  const root = corpus.byKey.get("m0");
  const rootTakes = await Promise.all(chunk(Array.from({ length: wide.rootTakes }), 30).map((group) =>
    askAlternatives(llm, corpus.spec, bibleValue, [{ context: null, original: root.text }], group.length, "alt", anglesFor(random, group.length))));
  rootTakes.flatMap((takes) => takes[0]).forEach((text, index) =>
    corpus.add({ key: `root:${index}`, parent: null, text, kind: "root", chapter: 0, of: "m0" }));

  const huge = corpus.byKey.get(`m${wide.hugeRetake.at}`);
  const hugeTakes = await Promise.all(chunk(Array.from({ length: wide.hugeRetake.n }), 30).map((group) =>
    askAlternatives(llm, corpus.spec, bibleValue, [{ context: corpus.byKey.get(huge.parent).text, original: huge.text }], group.length, "reroll", anglesFor(random, group.length))));
  hugeTakes.flatMap((takes) => takes[0]).forEach((text, index) =>
    corpus.add({ key: `huge:${index}`, parent: huge.parent, text, kind: "retake", chapter: huge.chapter, of: huge.key }));

  const fanKey = `m${wide.fan.at}`;
  const fanDirections = await askDirections(llm, corpus.spec, bibleValue, corpus.context(fanKey, 3), wide.fan.n);
  await Promise.all(fanDirections.slice(0, wide.fan.n).map((direction) =>
    addFork(llm, corpus, bibleValue, fanKey, direction, integerBetween(random, wide.fan.len), 1)));

  const twoKey = `m${wide.twoLevel.at}`;
  const twoDirections = await askDirections(llm, corpus.spec, bibleValue, corpus.context(twoKey, 3), wide.twoLevel.n);
  const twoBranches = (await Promise.all(twoDirections.slice(0, wide.twoLevel.n).map((direction) =>
    addFork(llm, corpus, bibleValue, twoKey, direction, 3, 1)))).filter((branch) => branch !== null);
  const firsts = twoBranches.map((branch) => branch.keys[0]);
  await alternatives(llm, corpus, bibleValue, firsts, firsts.map(() => wide.twoLevel.sub), "alt", "retake", 2);
}

async function ternaryStory(llm, corpus) {
  const { spec } = corpus;
  corpus.bible = await askBible(llm, spec);
  const bibleValue = bibleText(corpus.bible);
  let frontier = [{ key: null, depth: 0 }];
  for (let depth = 1; depth <= spec.ternary.depth; depth += 1) {
    const answers = await Promise.all(frontier.map((node) =>
      askChoices(llm, spec, bibleValue, node.key === null ? [] : corpus.context(node.key, 3), depth, spec.ternary.depth)
        .then((choices) => ({ node, choices }))));
    frontier = [];
    for (const { node, choices } of answers) {
      choices.forEach((choice, index) => {
        const key = node.key === null ? `t${index}` : `${node.key}.${index}`;
        corpus.add({ key, parent: node.key, text: choice.text, instruction: choice.instruction, kind: "choice", chapter: 0, human: false });
        frontier.push({ key, depth });
      });
    }
  }
  corpus.firstChapterTitle = "The Ash House";
  corpus.mainEnd = corpus.nodes.filter((node) => /^t0(\.0)*$/.test(node.key)).at(-1)?.key ?? null;
}

async function tavernStory(llm, corpus, random) {
  const { spec } = corpus;
  corpus.bible = await askBible(llm, spec);
  const bibleValue = bibleText(corpus.bible);
  const scenes = await askChapters(llm, spec, corpus.bible, spec.roleplay.scenes);
  const names = { user: spec.roleplay.user, char: spec.roleplay.char };
  const turns = (await Promise.all(scenes.map((scene, index) =>
    askTurns(llm, spec, bibleValue, scene, index > 0 ? scenes[index - 1].summary : null, spec.roleplay.turnsPerScene, names)))).flat();
  const charTurns = turns.map((turn, index) => ({ turn, index })).filter(({ turn }) => turn.speaker === "char" && random() < 0.5);
  const groups = chunk(charTurns, 5);
  const swipes = await Promise.all(groups.map((group) => askAlternatives(llm, spec, bibleValue,
    group.map(({ index }) => ({ context: turns[index - 1]?.text ?? null, original: turns[index].text })),
    integerBetween(random, spec.roleplay.swipes), "reroll")));
  const swipesByIndex = new Map();
  groups.forEach((group, groupIndex) => group.forEach(({ index }, item) => swipesByIndex.set(index, swipes[groupIndex][item])));
  corpus.tavern = { names, turns: turns.map((turn, index) => ({ ...turn, swipes: swipesByIndex.get(index) ?? [] })) };
}

async function generate(llm, spec, outDirectory, log) {
  const random = seededRandom(spec.id);
  const corpus = new Corpus(spec);
  const started = Date.now();
  if (spec.ternary !== undefined) await ternaryStory(llm, corpus);
  else if (spec.roleplay !== undefined) await tavernStory(llm, corpus, random);
  else {
    const bibleValue = await mainLine(llm, corpus, random);
    await forks(llm, corpus, bibleValue, random);
    await wideFeatures(llm, corpus, bibleValue, random);
    await retakesAndEdits(llm, corpus, bibleValue, random);
  }
  await writeFile(path.join(outDirectory, `${spec.id}.json.gz`), gzipSync(JSON.stringify(corpus), { level: 9 }));
  log(`${spec.id}: ${corpus.nodes.length} parts, ${corpus.branches.length} branches, ${Math.round((Date.now() - started) / 1000)} s`);
}

const argv = process.argv.slice(2);
const option = (name, fallback) => {
  const index = argv.indexOf(name);
  return index < 0 ? fallback : argv[index + 1];
};
const offline = argv.includes("--offline");
const here = path.dirname(fileURLToPath(import.meta.url));
const outDirectory = path.resolve(option("--out", path.join(here, offline ? "corpus-offline" : "../corpus")));
const only = option("--only", null)?.split(",") ?? null;
const log = (line) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
await mkdir(outDirectory, { recursive: true });
const llm = new Llm({
  cacheDir: path.join(here, offline ? "cache-offline" : "cache"),
  concurrency: Number(option("--concurrency", "16")),
  offline,
  log
});
const progress = setInterval(() => log(`requests ${llm.stats.requests}, cached ${llm.stats.cached}, failed ${llm.stats.failed}, $${llm.costUsd().toFixed(3)}`), 30_000);
const results = await Promise.allSettled(STORIES.filter((spec) => only === null || only.includes(spec.id))
  .map((spec) => generate(llm, spec, outDirectory, log)));
clearInterval(progress);
results.forEach((result) => { if (result.status === "rejected") log(`FAILED: ${result.reason?.message ?? result.reason}`); });
log(`done: requests ${llm.stats.requests}, cached ${llm.stats.cached}, failed ${llm.stats.failed}, input ${llm.stats.inputTokens}, output ${llm.stats.outputTokens}, cost $${llm.costUsd().toFixed(3)}`);
if (results.some((result) => result.status === "rejected")) process.exitCode = 1;
