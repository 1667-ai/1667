import type { StoryNode } from "./types.js";

export interface MemorySource {
  readonly partId: string;
  readonly partNumber: number;
}

export interface MemorySection {
  readonly text: string;
  readonly sources: readonly MemorySource[];
}

interface Document {
  readonly text: string;
  readonly terms: readonly string[];
  readonly length: number;
}

interface Match {
  readonly partId: string;
  readonly partNumber: number;
  score: number;
  strongest: number;
  offset: number;
}

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const COMMON = new Set((
  "a an and are as at be but by can continue did do does for from had has have he her " +
  "here him his how i if in into is it its my of on or our she so story that the their them " +
  "then there they this to was we were what when where which who why will with would you your"
).split(" "));

function term(word: string): string {
  return word.normalize("NFC").toLowerCase();
}

/** One path at a time. Never index the tree, instructions, or summaries.
 * Compare the actual text because a new snapshot may reuse a part id. */
class StoryMemoryIndex {
  private readonly documents = new Map<string, Document>();
  private readonly postings = new Map<string, Map<string, { count: number; offset: number }>>();
  private length = 0;

  update(parts: readonly StoryNode[], positions: ReadonlyMap<string, number>): void {
    for (const [id, document] of this.documents) {
      const index = positions.get(id);
      if (index !== undefined && parts[index]!.text === document.text) continue;
      for (const word of document.terms) {
        const posting = this.postings.get(word)!;
        posting.delete(id);
        if (posting.size === 0) this.postings.delete(word);
      }
      this.documents.delete(id);
      this.length -= document.length;
    }
    for (const [id, index] of positions) {
      if (this.documents.has(id)) continue;
      const text = parts[index]!.text;
      const terms: string[] = [];
      let length = 0;
      for (const match of text.matchAll(WORD)) {
        const word = term(match[0]);
        if (COMMON.has(word)) continue;
        length++;
        let posting = this.postings.get(word);
        if (posting === undefined) {
          posting = new Map();
          this.postings.set(word, posting);
        }
        const previous = posting.get(id);
        if (previous === undefined) {
          posting.set(id, { count: 1, offset: match.index });
          terms.push(word);
        } else previous.count++;
      }
      this.documents.set(id, { text, terms, length });
      this.length += length;
    }
  }

  rank(query: ReadonlyMap<string, number>, positions: ReadonlyMap<string, number>): Match[] {
    const matches = new Map<string, Match>();
    const average = this.length / this.documents.size;
    // BM25 with k1 = 1.2 and b = 0.75. Keep the best term's position so a
    // long part yields the passage that matched, even near its end.
    for (const [word, weight] of query) {
      const posting = this.postings.get(word);
      if (posting === undefined) continue;
      const idf = Math.log(1 + (this.documents.size - posting.size + 0.5) / (posting.size + 0.5));
      for (const [id, { count, offset }] of posting) {
        const position = positions.get(id);
        if (position === undefined) continue;
        const length = this.documents.get(id)!.length;
        const score = weight * idf * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * length / average));
        const match = matches.get(id) ?? {
          partId: id, partNumber: position + 1, score: 0, strongest: 0, offset
        };
        match.score += score;
        if (score > match.strongest) {
          match.strongest = score;
          match.offset = offset;
        }
        matches.set(id, match);
      }
    }
    return [...matches.values()].sort((a, b) => b.score - a.score || b.partNumber - a.partNumber);
  }
}

// Keep only the most recent story in memory. Server snapshots and client
// payloads are replaced on every edit, so object identity cannot key the index.
let current: { storyId: string; index: StoryMemoryIndex } | undefined;

function memoryQuery(direction: string, keys: readonly string[], chapter: string, scene: string): Map<string, number> {
  const query = new Map<string, number>();
  function add(text: string, weight: number): void {
    for (const match of text.matchAll(WORD)) {
      const word = term(match[0]);
      if (!COMMON.has(word)) query.set(word, Math.max(weight, query.get(word) ?? 0));
    }
  }
  add(direction, 3);
  for (const key of keys) add(key, 2);
  add(chapter, 2);
  // Names in recent prose are useful even on an empty Continue. Avoid
  // treating every ordinary word in the passage as a retrieval cue.
  for (const match of scene.matchAll(WORD)) {
    if (/^\p{Lu}/u.test(match[0])) add(match[0], 1);
  }
  return query;
}

function excerpt(text: string, offset: number, limit: number): string {
  if (text.length <= limit) return text.trim();
  let start = Math.max(0, Math.min(text.length - limit, offset - Math.floor(limit / 3)));
  let end = start + limit;
  // Prefer complete words without moving the matching term out of view.
  const space = text.slice(start, Math.min(offset, start + 40)).search(/\s/u);
  if (start > 0 && space >= 0) start += space + 1;
  const last = text.lastIndexOf(" ", end);
  if (end < text.length && last > Math.max(offset, end - 40)) end = last;
  if (/[\uDC00-\uDFFF]/u.test(text[start]!)) start++;
  if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end]!)) end--;
  return text.slice(start, end).trim();
}

export function recallStoryPassages(input: {
  storyId: string;
  parts: readonly StoryNode[];
  retained: ReadonlySet<string>;
  direction: string;
  keys: readonly string[];
  chapter: string;
  budget: number;
}): MemorySection | null {
  const { parts, retained, storyId } = input;
  const characters = (input.budget - 4) * 4;
  let text = "Memory\nUse these earlier story passages only as background for the scene.";
  if (characters < text.length + 48) return null;
  const positions = new Map<string, number>();
  parts.forEach((part, index) => {
    if (part.role !== "summary" && !retained.has(part.id) && part.text.trim()) positions.set(part.id, index);
  });
  if (positions.size === 0) return null;
  const scene = parts.slice(-3).filter((part) => retained.has(part.id))
    .map((part) => part.text.slice(-1_000)).join("\n");
  const query = memoryQuery(input.direction, input.keys, input.chapter, scene);
  if (query.size === 0) return null;
  if (current?.storyId !== storyId) current = { storyId, index: new StoryMemoryIndex() };
  current.index.update(parts, positions);
  const sources: MemorySource[] = [];
  // The estimate includes the heading, part labels, and message framing.
  for (const match of current.index.rank(query, positions)) {
    const label = `\n\n[Part ${match.partNumber}]\n`;
    const available = characters - text.length - label.length;
    if (available < 48 || sources.length === 6) break;
    const passage = excerpt(parts[match.partNumber - 1]!.text, match.offset, Math.min(960, available));
    if (passage.length === 0) continue;
    text += label + passage;
    sources.push({ partId: match.partId, partNumber: match.partNumber });
  }
  return sources.length === 0 ? null : { text, sources };
}
