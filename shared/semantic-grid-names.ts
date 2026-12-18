import type { GridFactHits } from "./semantic-grid-facts.js";
import type { GridNeighbours } from "./semantic-grid-neighbours.js";
import { isFillerGridWord, type GridTextModel } from "./semantic-grid-text.js";

const MAX_TITLE_CHARACTERS = 24;
const NAME_SEPARATOR = " · ";
const FALLBACK_NAME = "Other";

/** Verbs that the -ed rule does not catch: they make poor names. */
const IRREGULAR_VERBS = new Set(
  ("sat felt left gives gave took taken came went gone saw seen told said knew known held kept stood spoke wrote written ran " +
    "began found thought brought bought made got put cut set hit lost paid sent spent sang rang fell rose rises makes takes " +
    "comes goes sees tells says holds keeps stands speaks writes runs begins finds thinks brings turned").split(" ")
);
const CJK_WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const KANA_ONLY = /^[\p{Script=Hiragana}ー]+$/u;

/** Names and nouns make better labels than verbs and adverbs. */
function wordQuality(model: GridTextModel, term: number): number {
  const word = model.terms[term]!;
  const length = [...word].length;
  let quality = 0.6 + 0.8 * model.properShare[term]!;
  if (CJK_WORD.test(word)) {
    if (KANA_ONLY.test(word)) quality *= 0.3;
    if (length < 2) quality *= 0.4;
    return quality;
  }
  if (length < 4) quality *= 0.7;
  if (/^[a-z]+(ed|ing|ly)$/u.test(word) || IRREGULAR_VERBS.has(word)) quality *= 0.5;
  return quality;
}

export function capitalizeGridWord(word: string): string {
  const first = [...word][0];
  return first === undefined ? word : first.toUpperCase() + word.slice(first.length);
}

function limitCharacters(text: string, limit: number): string {
  const characters = [...text];
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join("").trimEnd()}…`;
}

/** Group names. A Fact names a group when its keys appear much more in the
 *  group than in the rest of the story; otherwise the two most distinctive
 *  words do. Names are unique. */
export function nameGridGroups(
  labels: Int32Array,
  groupCount: number,
  model: GridTextModel,
  hits: GridFactHits
): string[] {
  const count = labels.length;
  const size = new Int32Array(groupCount);
  for (let part = 0; part < count; part += 1) size[labels[part]!]! += 1;
  const names: string[] = new Array<string>(groupCount).fill("");
  const used = new Set<string>();

  // Facts: each Fact may name only the group where it fits best.
  const factCount = hits.facts.length;
  const inGroup = new Int32Array(groupCount * factCount);
  for (let part = 0; part < count; part += 1) {
    for (let fact = 0; fact < factCount; fact += 1) {
      if (hits.hit[part * factCount + fact] === 1) inGroup[labels[part]! * factCount + fact]! += 1;
    }
  }
  const candidates: { score: number; fact: number }[][] = Array.from({ length: groupCount }, () => []);
  for (let fact = 0; fact < factCount; fact += 1) {
    const total = hits.total[fact]!;
    let best = -1;
    let bestScore = 0;
    for (let group = 0; group < groupCount; group += 1) {
      const inside = inGroup[group * factCount + fact]!;
      if (inside < 2 || size[group]! === 0) continue;
      const precision = inside / size[group]!;
      const outsideRate = (total - inside) / Math.max(1, count - size[group]!);
      if (precision < 2 * outsideRate || inside / total < 0.4) continue;
      const score = precision * (inside / total);
      if (score > bestScore) { bestScore = score; best = group; }
    }
    if (best >= 0) candidates[best]!.push({ score: bestScore, fact });
  }
  for (let group = 0; group < groupCount; group += 1) {
    const ranked = candidates[group]!.sort((a, b) => b.score - a.score || a.fact - b.fact);
    const chosen = ranked.filter((entry, rank) => rank === 0 || (rank === 1 && entry.score >= 0.5 * ranked[0]!.score)).map((entry) => hits.facts[entry.fact]!.name.trim());
    const name = chosen.join(NAME_SEPARATOR);
    if (chosen.length > 0 && !used.has(name)) { names[group] = name; used.add(name); }
  }

  // Words for the other groups.
  const vocabularySize = model.documentFrequency.length;
  const needsWords = names.some((name) => name === "");
  if (needsWords && vocabularySize > 0) {
    const inside = new Int32Array(groupCount * vocabularySize);
    for (let part = 0; part < count; part += 1) {
      const base = labels[part]! * vocabularySize;
      for (let at = model.indptr[part]!; at < model.indptr[part + 1]!; at += 1) inside[base + model.indices[at]!]! += 1;
    }
    for (let group = 0; group < groupCount; group += 1) {
      if (names[group] !== "") continue;
      const ranked: { score: number; term: number }[] = [];
      for (let term = 0; term < vocabularySize; term += 1) {
        const here = inside[group * vocabularySize + term]!;
        if (here < 2 || model.isPair[term] === 1) continue;
        const coverage = here / size[group]!;
        const lift = coverage / (model.documentFrequency[term]! / count);
        if (lift <= 1.5) continue;
        ranked.push({ score: coverage * Math.log(lift) * wordQuality(model, term), term });
      }
      ranked.sort((a, b) => b.score - a.score || a.term - b.term);
      const words: string[] = [];
      for (const entry of ranked) {
        const surface = capitalizeGridWord(model.surfaces[entry.term]!);
        if (words.length < 2 && !words.some((word) => word.toLowerCase() === surface.toLowerCase())) words.push(surface);
        if (words.length === 2) break;
      }
      let name = words.join(NAME_SEPARATOR);
      // A taken name takes the next word instead.
      if (name !== "" && used.has(name)) {
        name = ranked.map((entry) => capitalizeGridWord(model.surfaces[entry.term]!)).find((word) => !used.has(word) && !used.has(`${words[0]}${NAME_SEPARATOR}${word}`)) ?? "";
        name = name === "" ? "" : words.length > 0 && words[0] !== name ? `${words[0]}${NAME_SEPARATOR}${name}` : name;
      }
      if (name !== "") { names[group] = name; used.add(name); }
    }
  }
  for (let group = 0; group < groupCount; group += 1) {
    if (names[group] !== "") continue;
    let name = FALLBACK_NAME;
    for (let number = 2; used.has(name); number += 1) name = `${FALLBACK_NAME} ${number}`;
    names[group] = name;
    used.add(name);
  }
  return names.map((name) => limitCharacters(name, 60));
}

const SENTENCE_END = /[.!?…:;"“”«»‘(\[—–-]$/u;
const CAPITALIZED = /\p{Lu}[\p{Script=Latin}'’-]*/gu;

/** The first capitalized Latin word (or pair) that does not start a sentence. */
function firstProperNoun(text: string, rarity: (word: string) => boolean): string | null {
  CAPITALIZED.lastIndex = 0;
  const matches = [...text.matchAll(CAPITALIZED)];
  for (let at = 0; at < matches.length; at += 1) {
    const match = matches[at]!;
    // A preview cuts at 100 units: a word at the very end may be only a piece.
    if (text.length >= 99 && match.index! + match[0].length >= text.length) continue;
    const before = text.slice(0, match.index).trimEnd();
    if (before === "" || SENTENCE_END.test(before)) continue;
    let word = match[0].replace(/['’]s$/u, "").replace(/-+$/u, "");
    if (word.length < 2 || isFillerGridWord(word) || !rarity(word)) continue;
    const next = matches[at + 1];
    if (next !== undefined && next.index === match.index! + match[0].length + 1 && text[match.index! + match[0].length] === " ") {
      const second = next[0].replace(/['’]s$/u, "");
      if (second.length > 1 && !isFillerGridWord(second)) word = `${word} ${second}`;
    }
    return word;
  }
  return null;
}

export interface GridTitleInput {
  readonly texts: readonly string[];
  readonly labels: Int32Array;
  readonly groupCount: number;
  readonly model: GridTextModel;
  readonly neighbours: GridNeighbours;
  readonly hits: GridFactHits;
  /** Parts to title; null for all. */
  readonly only: readonly number[] | null;
}

/** Short tile titles: a Fact name the part mentions that is not in most of its
 *  group, else its first proper noun, else its most distinctive word that its
 *  neighbours share, else its first words. */
export function titleGridParts(input: GridTitleInput, titles: string[]): void {
  const { texts, labels, groupCount, model, neighbours, hits } = input;
  const count = texts.length;
  const factCount = hits.facts.length;
  const size = new Int32Array(groupCount);
  for (let part = 0; part < count; part += 1) size[labels[part]!]! += 1;
  const inGroup = new Int32Array(groupCount * Math.max(1, factCount));
  for (let part = 0; part < count; part += 1) {
    for (let fact = 0; fact < factCount; fact += 1) if (hits.hit[part * factCount + fact] === 1) inGroup[labels[part]! * factCount + fact]! += 1;
  }
  const commonLimit = Math.max(3, Math.floor(count * 0.08));
  const properNounLimit = Math.max(3, Math.floor(count * 0.04));
  const rarity = (word: string): boolean => {
    const df = model.frequencyOfKey.get(word.normalize("NFC").toLowerCase().replace(/s$/u, ""));
    return df === undefined || df <= properNounLimit;
  };
  const dense = new Float32Array(model.documentFrequency.length);
  const targets = input.only ?? Array.from({ length: count }, (_, part) => part);
  for (const part of targets) {
    titles[part] = limitCharacters(pickTitle(part), MAX_TITLE_CHARACTERS);
  }

  function pickTitle(part: number): string {
    const text = texts[part]!;
    // 1. A Fact name that sets the part apart within its group.
    let bestFact = -1;
    for (let fact = 0; fact < factCount; fact += 1) {
      if (hits.hit[part * factCount + fact] !== 1) continue;
      const name = hits.facts[fact]!.name.trim();
      if ([...name].length > MAX_TITLE_CHARACTERS) continue;
      const share = inGroup[labels[part]! * factCount + fact]! / Math.max(1, size[labels[part]!]!);
      if (share >= 0.5 && size[labels[part]!]! > 3) continue;
      if (bestFact < 0 || hits.total[fact]! < hits.total[bestFact]!) bestFact = fact;
    }
    if (bestFact >= 0) return hits.facts[bestFact]!.name.trim();
    // 2. The first proper noun.
    const noun = firstProperNoun(text, rarity);
    if (noun !== null) return noun;
    // 3. The most distinctive word that the nearest neighbours share.
    const base = model.indptr[part]!;
    const end = model.indptr[part + 1]!;
    if (end > base) {
      const near: number[] = [];
      for (let slot = 0; slot < 3; slot += 1) {
        const other = neighbours.index[part * neighbours.k + slot]!;
        if (other >= 0) near.push(other);
      }
      for (const other of near) for (let at = model.indptr[other]!; at < model.indptr[other + 1]!; at += 1) dense[model.indices[at]!]! += model.values[at]!;
      let best = -1;
      let bestScore = 0;
      for (let at = base; at < end; at += 1) {
        const term = model.indices[at]!;
        // A pair of words that the neighbours share names a tile well; a single word needs less proof.
        const pair = model.isPair[term] === 1;
        // Verb forms make odd pairs ("Rubbed face"): a name or a noun pair reads better.
        if (pair && (dense[term]! === 0 || /(ed|ing|ly)( |$)/u.test(model.terms[term]!) || model.terms[term]!.split(" ").some((word) => IRREGULAR_VERBS.has(word)) || model.terms[term]!.split(" ").some((word) => (model.frequencyOfKey.get(word) ?? 0) > commonLimit))) continue;
        const score = model.values[at]! * (0.15 + dense[term]!) * (pair ? 1.3 : wordQuality(model, term));
        if (score > bestScore) { bestScore = score; best = term; }
      }
      for (const other of near) for (let at = model.indptr[other]!; at < model.indptr[other + 1]!; at += 1) dense[model.indices[at]!] = 0;
      if (best >= 0) return capitalizeGridWord(model.surfaces[best]!);
    }
    // 4. The first words.
    const tokens = model.tokens[part]!;
    if (CJK_WORD.test(text)) return [...text.replace(/\s+/gu, "")].slice(0, 8).join("");
    if (tokens.surfaces.length > 0) return capitalizeGridWord(tokens.surfaces.slice(0, 2).join(" "));
    // Only filler words or marks: no word may stand as the title.
    return "—";
  }
}
