import type { GridTextModel } from "./semantic-grid-text.js";

export const GRID_NEIGHBOURS = 12;
/** A word in more parts than this adds cost but little signal to a neighbour search. */
const MAX_POSTING_LENGTH = 300;

export interface GridNeighbours {
  readonly k: number;
  /** n * k part indices, -1 where a part has fewer neighbours. */
  readonly index: Int32Array;
  /** Cosine similarity of each neighbour, descending per part. */
  readonly similarity: Float32Array;
}

/** Cosine k-nearest neighbours through an inverted index, so the cost stays
 *  near linear in the parts and never builds an n by n array. */
export function findGridNeighbours(model: GridTextModel, k = GRID_NEIGHBOURS): GridNeighbours {
  const { count, indptr, indices, values, documentFrequency } = model;
  const vocabularySize = documentFrequency.length;
  const postingStart = new Int32Array(vocabularySize + 1);
  for (let term = 0; term < vocabularySize; term += 1) {
    postingStart[term + 1] = postingStart[term]! + (documentFrequency[term]! <= MAX_POSTING_LENGTH ? documentFrequency[term]! : 0);
  }
  const fill = postingStart.slice(0, vocabularySize);
  const postingDoc = new Int32Array(postingStart[vocabularySize]!);
  const postingValue = new Float32Array(postingStart[vocabularySize]!);
  for (let doc = 0; doc < count; doc += 1) {
    for (let at = indptr[doc]!; at < indptr[doc + 1]!; at += 1) {
      const term = indices[at]!;
      if (documentFrequency[term]! > MAX_POSTING_LENGTH) continue;
      const slot = fill[term]!++;
      postingDoc[slot] = doc;
      postingValue[slot] = values[at]!;
    }
  }
  const index = new Int32Array(count * k).fill(-1);
  const similarity = new Float32Array(count * k);
  const score = new Float32Array(count);
  const seen = new Uint8Array(count);
  const touched = new Int32Array(count);
  const bestDoc = new Int32Array(k);
  const bestScore = new Float32Array(k);
  for (let doc = 0; doc < count; doc += 1) {
    let touchedCount = 0;
    for (let at = indptr[doc]!; at < indptr[doc + 1]!; at += 1) {
      const term = indices[at]!;
      if (documentFrequency[term]! > MAX_POSTING_LENGTH) continue;
      const weight = values[at]!;
      for (let slot = postingStart[term]!; slot < postingStart[term + 1]!; slot += 1) {
        const other = postingDoc[slot]!;
        if (other === doc) continue;
        if (seen[other] === 0) { seen[other] = 1; touched[touchedCount++] = other; }
        score[other]! += weight * postingValue[slot]!;
      }
    }
    let kept = 0;
    for (let t = 0; t < touchedCount; t += 1) {
      const other = touched[t]!;
      const value = score[other]!;
      score[other] = 0;
      seen[other] = 0;
      if (kept === k && (value < bestScore[k - 1]! || (value === bestScore[k - 1]! && other > bestDoc[k - 1]!))) continue;
      // Insertion into the short descending list; ties go to the lower index.
      let position = kept < k ? kept++ : k - 1;
      while (position > 0 && (bestScore[position - 1]! < value || (bestScore[position - 1]! === value && bestDoc[position - 1]! > other))) {
        bestScore[position] = bestScore[position - 1]!;
        bestDoc[position] = bestDoc[position - 1]!;
        position -= 1;
      }
      bestScore[position] = value;
      bestDoc[position] = other;
    }
    for (let slot = 0; slot < kept; slot += 1) {
      index[doc * k + slot] = bestDoc[slot]!;
      similarity[doc * k + slot] = bestScore[slot]!;
    }
  }
  return { k, index, similarity };
}
