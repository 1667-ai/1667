import type { GridNeighbours } from "./semantic-grid-neighbours.js";
import { createGridRandom } from "./semantic-grid-random.js";
import type { GridTextModel } from "./semantic-grid-text.js";

const ITERATIONS = 12;
/** Share of a part's score that comes from its neighbours: a 100-character preview holds too few words to decide alone. */
const NEIGHBOUR_SHARE = 0.45;
const MIN_GROUP_PARTS = 5;
const MIN_GROUP_SHARE = 0.02;
const SMOOTHING_ROUNDS = 8;

/** Group count grows with the part count: 3 to maxGroups. */
export function chooseGridGroupCount(partCount: number, maxGroups: number): number {
  return Math.max(Math.min(3, partCount), Math.min(maxGroups, Math.round(Math.sqrt(partCount) / 4)));
}

function hasTerms(model: GridTextModel, doc: number): boolean {
  return model.indptr[doc + 1]! > model.indptr[doc]!;
}

/** Spherical k-means on the sparse vectors. Each part's score is blended with
 *  the scores of its nearest neighbours. `seedLabels` (warm start) gives the
 *  groups that already exist; -1 marks a part without one. Parts without any
 *  word keep -1 in the result. */
export function clusterGridParts(
  model: GridTextModel,
  neighbours: GridNeighbours,
  groupCount: number,
  seedLabels: Int32Array | null
): { labels: Int32Array; scores: Float32Array } {
  const { count, indptr, indices, values } = model;
  const vocabularySize = model.documentFrequency.length;
  const labels = new Int32Array(count).fill(-1);
  const scores = new Float32Array(count * groupCount);
  if (vocabularySize === 0 || count === 0) return { labels, scores };
  const centroids = new Float32Array(groupCount * vocabularySize);
  const random = createGridRandom(0x51ed + count);

  const dotWithCentroid = (doc: number, group: number): number => {
    let sum = 0;
    const base = group * vocabularySize;
    for (let at = indptr[doc]!; at < indptr[doc + 1]!; at += 1) sum += values[at]! * centroids[base + indices[at]!]!;
    return sum;
  };
  const scatter = (doc: number, group: number): void => {
    const base = group * vocabularySize;
    for (let at = indptr[doc]!; at < indptr[doc + 1]!; at += 1) centroids[base + indices[at]!]! += values[at]!;
  };
  const normalizeCentroid = (group: number): boolean => {
    const base = group * vocabularySize;
    let norm = 0;
    for (let term = 0; term < vocabularySize; term += 1) norm += centroids[base + term]! ** 2;
    if (norm === 0) return false;
    norm = Math.sqrt(norm);
    for (let term = 0; term < vocabularySize; term += 1) centroids[base + term]! /= norm;
    return true;
  };

  const seeded = seedLabels !== null && seedLabels.some((label) => label >= 0);
  if (seeded) {
    for (let doc = 0; doc < count; doc += 1) if (seedLabels[doc]! >= 0 && hasTerms(model, doc)) scatter(doc, seedLabels[doc]!);
    for (let group = 0; group < groupCount; group += 1) if (!normalizeCentroid(group)) reseed(group);
  } else {
    // k-means++ on cosine distance.
    const nearest = new Float32Array(count).fill(1);
    let first = -1;
    for (let doc = 0; doc < count; doc += 1) {
      if (hasTerms(model, doc) && (first < 0 || indptr[doc + 1]! - indptr[doc]! > indptr[first + 1]! - indptr[first]!) && random() < 0.5) first = doc;
    }
    if (first < 0) first = Array.from({ length: count }, (_, doc) => doc).find((doc) => hasTerms(model, doc)) ?? 0;
    for (let group = 0; group < groupCount; group += 1) {
      const pick = group === 0 ? first : samplePart(nearest, random);
      scatter(pick, group);
      normalizeCentroid(group);
      for (let doc = 0; doc < count; doc += 1) {
        if (!hasTerms(model, doc)) { nearest[doc] = 0; continue; }
        const distance = 1 - dotWithCentroid(doc, group);
        if (group === 0 || distance < nearest[doc]!) nearest[doc] = Math.max(0, distance) ** 2;
      }
    }
  }

  function reseed(group: number): void {
    // An empty group takes the part that fits its group least.
    let pick = -1;
    let worst = Infinity;
    for (let doc = 0; doc < count; doc += 1) {
      if (!hasTerms(model, doc)) continue;
      const fit = labels[doc]! >= 0 ? scores[doc * groupCount + labels[doc]!]! : 0;
      if (fit < worst) { worst = fit; pick = doc; }
    }
    if (pick >= 0) { centroids.fill(0, group * vocabularySize, (group + 1) * vocabularySize); scatter(pick, group); normalizeCentroid(group); }
  }

  const own = new Float32Array(count * groupCount);
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    for (let doc = 0; doc < count; doc += 1) {
      if (!hasTerms(model, doc)) continue;
      for (let group = 0; group < groupCount; group += 1) own[doc * groupCount + group] = dotWithCentroid(doc, group);
    }
    let changed = 0;
    const k = neighbours.k;
    for (let doc = 0; doc < count; doc += 1) {
      if (!hasTerms(model, doc)) continue;
      let weightSum = 0;
      for (let slot = 0; slot < k; slot += 1) {
        const other = neighbours.index[doc * k + slot]!;
        if (other >= 0 && hasTerms(model, other)) weightSum += neighbours.similarity[doc * k + slot]!;
      }
      let best = 0;
      let bestScore = -Infinity;
      for (let group = 0; group < groupCount; group += 1) {
        let blended = own[doc * groupCount + group]!;
        if (weightSum > 0) {
          let around = 0;
          for (let slot = 0; slot < k; slot += 1) {
            const other = neighbours.index[doc * k + slot]!;
            if (other >= 0 && hasTerms(model, other)) around += neighbours.similarity[doc * k + slot]! * own[other * groupCount + group]!;
          }
          blended = (1 - NEIGHBOUR_SHARE) * blended + NEIGHBOUR_SHARE * (around / weightSum);
        }
        scores[doc * groupCount + group] = blended;
        if (blended > bestScore) { bestScore = blended; best = group; }
      }
      if (labels[doc] !== best) { labels[doc] = best; changed += 1; }
    }
    centroids.fill(0);
    for (let doc = 0; doc < count; doc += 1) if (labels[doc]! >= 0) scatter(doc, labels[doc]!);
    for (let group = 0; group < groupCount; group += 1) if (!normalizeCentroid(group)) reseed(group);
    if (changed === 0 && iteration > 0) break;
  }
  return { labels, scores };
}

function samplePart(weights: Float32Array, random: () => number): number {
  let total = 0;
  for (let i = 0; i < weights.length; i += 1) total += weights[i]!;
  if (total <= 0) return Math.floor(random() * weights.length);
  let target = random() * total;
  for (let i = 0; i < weights.length; i += 1) {
    target -= weights[i]!;
    if (target <= 0) return i;
  }
  return weights.length - 1;
}

/** Make each group one region of the grid. An iterated-modes pass lets each
 *  part weigh its own text score against the groups of its grid neighbours,
 *  then every piece of a group that is cut off from its largest piece joins the
 *  group it borders most. A group is never emptied. */
export function smoothGroupsOnGrid(
  labels: Int32Array,
  scores: Float32Array,
  groupCount: number,
  cells: Int32Array,
  columns: number,
  rows: number
): void {
  const count = labels.length;
  const owner = new Int32Array(columns * rows).fill(-1);
  for (let part = 0; part < count; part += 1) owner[cells[part]!] = part;
  const size = new Int32Array(groupCount);
  for (let part = 0; part < count; part += 1) size[labels[part]!]! += 1;
  const next = new Int32Array(count);
  const votes = new Float32Array(groupCount);
  // Own scores are cosines of about 0.05 to 0.5: scale each part by its best.
  const best = new Float32Array(count);
  for (let part = 0; part < count; part += 1) {
    let top = 0;
    for (let group = 0; group < groupCount; group += 1) top = Math.max(top, scores[part * groupCount + group]!);
    best[part] = top;
  }
  for (let round = 0; round < SMOOTHING_ROUNDS; round += 1) {
    for (let part = 0; part < count; part += 1) {
      const cell = cells[part]!;
      const column = cell % columns;
      const row = (cell - column) / columns;
      votes.fill(0);
      let neighbourCount = 0;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const x = column + dx;
          const y = row + dy;
          if (x < 0 || y < 0 || x >= columns || y >= rows) continue;
          const other = owner[y * columns + x]!;
          if (other < 0) continue;
          const weight = Math.abs(dx) <= 1 && Math.abs(dy) <= 1 ? 1 : 0.4;
          votes[labels[other]!]! += weight;
          neighbourCount += weight;
        }
      }
      let pick = labels[part]!;
      if (neighbourCount > 0) {
        let bestValue = -Infinity;
        for (let group = 0; group < groupCount; group += 1) {
          const own = best[part]! > 0 ? scores[part * groupCount + group]! / best[part]! : 0;
          const value = own + votes[group]! / neighbourCount;
          if (value > bestValue) { bestValue = value; pick = group; }
        }
      }
      next[part] = pick;
    }
    let changed = 0;
    for (let part = 0; part < count; part += 1) {
      const from = labels[part]!;
      const to = next[part]!;
      if (from === to || size[from]! <= 1) continue;
      size[from]! -= 1;
      size[to]! += 1;
      labels[part] = to;
      changed += 1;
    }
    if (changed === 0) break;
  }
  const around = (part: number): number[] => partsAround(part, cells, columns, rows, owner);
  joinStrayPieces(labels, groupCount, around);
  absorbSmallGroups(labels, groupCount, around);
}

/** The parts in the eight cells around a part. */
function partsAround(part: number, cells: Int32Array, columns: number, rows: number, owner: Int32Array): number[] {
  const column = cells[part]! % columns;
  const row = Math.floor(cells[part]! / columns);
  const around: number[] = [];
  for (let y = Math.max(0, row - 1); y <= Math.min(rows - 1, row + 1); y += 1) {
    for (let x = Math.max(0, column - 1); x <= Math.min(columns - 1, column + 1); x += 1) {
      const other = owner[y * columns + x]!;
      if (other >= 0 && other !== part) around.push(other);
    }
  }
  return around;
}

/** Moves `members`, all of one group, to the other group they border most. Returns that group, or -1 when they border none. */
function joinBorderingGroup(members: readonly number[], labels: Int32Array, groupCount: number, around: (part: number) => number[]): number {
  const from = labels[members[0]!]!;
  const contact = new Int32Array(groupCount);
  for (const part of members) for (const other of around(part)) if (labels[other] !== from) contact[labels[other]!]! += 1;
  const most = Math.max(...contact);
  if (most === 0) return -1;
  const target = contact.indexOf(most);
  for (const part of members) labels[part] = target;
  return target;
}

/** A piece of a group that touches none of its largest piece joins the neighbouring group it borders most. */
function joinStrayPieces(labels: Int32Array, groupCount: number, around: (part: number) => number[]): void {
  for (let round = 0; round < 6; round += 1) {
    const seen = new Uint8Array(labels.length);
    const pieces: number[][] = [];
    for (let part = 0; part < labels.length; part += 1) {
      if (seen[part] === 1) continue;
      seen[part] = 1;
      const members = [part];
      for (let at = 0; at < members.length; at += 1) {
        for (const other of around(members[at]!)) if (seen[other] === 0 && labels[other] === labels[part]) { seen[other] = 1; members.push(other); }
      }
      pieces.push(members);
    }
    const largest = new Map<number, number[]>();
    for (const piece of pieces) if (piece.length > (largest.get(labels[piece[0]!]!)?.length ?? 0)) largest.set(labels[piece[0]!]!, piece);
    const strays = pieces.filter((piece) => largest.get(labels[piece[0]!]!) !== piece);
    if (strays.filter((piece) => joinBorderingGroup(piece, labels, groupCount, around) >= 0).length === 0) break;
  }
}

/** A group of only a few tiles is clutter: it joins the group it borders most. */
function absorbSmallGroups(labels: Int32Array, groupCount: number, around: (part: number) => number[]): void {
  const minimum = Math.max(MIN_GROUP_PARTS, Math.floor(labels.length * MIN_GROUP_SHARE));
  const members: number[][] = Array.from({ length: groupCount }, () => []);
  labels.forEach((group, part) => members[group]!.push(part));
  const order = members.map((_, group) => group).sort((a, b) => members[a]!.length - members[b]!.length);
  for (const group of order) {
    if (members[group]!.length === 0 || members[group]!.length >= minimum) continue;
    const target = joinBorderingGroup(members[group]!, labels, groupCount, around);
    if (target >= 0) { members[target]!.push(...members[group]!); members[group] = []; }
  }
}
