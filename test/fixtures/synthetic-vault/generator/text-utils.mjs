// Deterministic helpers: seeded random numbers, count distribution, the
// procedural near-copy edits that stand in for a writer's small changes, and
// the offline placeholder text that lets the builder run without the API.

import { createHash } from "node:crypto";

export function seededRandom(seedText) {
  let state = createHash("sha256").update(seedText).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function integerBetween(random, [low, high]) {
  return low + Math.floor(random() * (high - low + 1));
}

export function pick(random, values) {
  return values[Math.floor(random() * values.length)];
}

/** Split `total` into `buckets` counts of roughly equal size with jitter. */
export function distribute(total, buckets, random) {
  const weights = Array.from({ length: buckets }, () => 0.7 + random() * 0.6);
  const sum = weights.reduce((a, b) => a + b, 0);
  const counts = weights.map((weight) => Math.max(1, Math.round((weight / sum) * total)));
  let difference = total - counts.reduce((a, b) => a + b, 0);
  for (let index = 0; difference !== 0; index = (index + 1) % buckets) {
    if (difference > 0) { counts[index] += 1; difference -= 1; }
    else if (counts[index] > 1) { counts[index] -= 1; difference += 1; }
  }
  return counts;
}

export function tail(text, chars) {
  return text.length <= chars ? text : `…${text.slice(text.length - chars)}`;
}

const SENTENCE = /[^.!?。！？]+[.!?。！？]+["”’」』)]*\s*/gu;

function sentences(text) {
  const found = text.match(SENTENCE);
  return found !== null && found.join("").length > text.length * 0.8 ? found : [text];
}

const WORD_SWAPS = [
  ["said", "murmured"], ["looked", "glanced"], ["quickly", "fast"], ["small", "little"],
  ["big", "large"], ["began", "started"], ["very ", ""], ["just ", ""], ["walked", "went"],
  ["dark", "dim"], ["quiet", "still"], ["asked", "wondered"], ["smiled", "grinned"]
];

const ADDED_SENTENCES = [
  "Nobody answered.", "The silence held a moment longer.", "Somewhere a door closed.",
  "It was later than anyone had thought.", "That, at least, was certain.",
  "She let the thought go.", "He did not look back."
];

/** A writer's small edit: drop, add, reorder or reword a little. */
export function nearCopy(text, random) {
  let parts = sentences(text).map((sentence) => sentence.trimEnd());
  const edits = 1 + Math.floor(random() * 3);
  for (let edit = 0; edit < edits; edit += 1) {
    const kind = random();
    if (kind < 0.3 && parts.length >= 3) {
      parts.splice(Math.floor(random() * parts.length), 1);
    } else if (kind < 0.5) {
      parts.splice(Math.floor(random() * (parts.length + 1)), 0, pick(random, ADDED_SENTENCES));
    } else if (kind < 0.65 && parts.length >= 2) {
      const index = Math.floor(random() * (parts.length - 1));
      [parts[index], parts[index + 1]] = [parts[index + 1], parts[index]];
    } else {
      const [from, to] = pick(random, WORD_SWAPS);
      parts = parts.map((sentence) => sentence.replace(from, to));
    }
  }
  const result = parts.join(" ");
  return result === text ? `${text} ${pick(random, ADDED_SENTENCES)}` : result;
}

const FAKE_WORDS = (
  "lamp harbor ledger rain stair window letter bell orchard engine winter "
  + "market river signal debt promise candle station archive garden storm "
  + "quiet broken golden narrow distant careful bitter open hidden late"
).split(" ");

/** Offline placeholder prose. Never used for analysis. */
export function fakeProse(random, words = 40 + Math.floor(random() * 80)) {
  const out = [];
  for (let index = 0; index < words; index += 1) out.push(pick(random, FAKE_WORDS));
  out[0] = out[0][0].toUpperCase() + out[0].slice(1);
  return `${out.join(" ")}.`;
}

export function stableId(...parts) {
  return createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16);
}
