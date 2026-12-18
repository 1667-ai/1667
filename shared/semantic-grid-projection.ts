import type { GridNeighbours } from "./semantic-grid-neighbours.js";
import { createGridRandom } from "./semantic-grid-random.js";

// Curve of the low-dimensional kernel 1 / (1 + a d^(2b)): the UMAP fit for
// spread 1 and minimum distance 0.5. A wide minimum distance spreads the
// points, which a grid snap wants.
const KERNEL_A = 0.583;
const KERNEL_B = 1.334;
const NEGATIVE_SAMPLES = 4;
const CLIP = 4;

export interface GridEdges {
  readonly head: Int32Array;
  readonly tail: Int32Array;
  /** Fuzzy membership in (0, 1]. */
  readonly weight: Float32Array;
}

/** Fuzzy simplicial set of the neighbour graph (UMAP): per-part kernel widths,
 *  then a probabilistic union of the two directions of each edge. */
export function buildGridEdges(neighbours: GridNeighbours, count: number): GridEdges {
  const { k, index, similarity } = neighbours;
  const directed = new Float32Array(count * k);
  for (let doc = 0; doc < count; doc += 1) {
    let used = 0;
    while (used < k && index[doc * k + used]! >= 0) used += 1;
    if (used === 0) continue;
    const base = doc * k;
    const rho = 1 - similarity[base]!;
    const target = Math.log2(Math.max(2, used));
    let low = 0;
    let high = Infinity;
    let sigma = 1;
    for (let step = 0; step < 24; step += 1) {
      let sum = 0;
      for (let slot = 0; slot < used; slot += 1) sum += Math.exp(-Math.max(0, 1 - similarity[base + slot]! - rho) / sigma);
      if (Math.abs(sum - target) < 1e-3) break;
      if (sum > target) { high = sigma; sigma = (low + sigma) / 2; } else { low = sigma; sigma = high === Infinity ? sigma * 2 : (sigma + high) / 2; }
    }
    for (let slot = 0; slot < used; slot += 1) directed[base + slot] = Math.exp(-Math.max(0, 1 - similarity[base + slot]! - rho) / sigma);
  }
  const head: number[] = [];
  const tail: number[] = [];
  const weight: number[] = [];
  for (let doc = 0; doc < count; doc += 1) {
    for (let slot = 0; slot < k; slot += 1) {
      const other = index[doc * k + slot]!;
      if (other < 0) break;
      const forward = directed[doc * k + slot]!;
      let backward = 0;
      for (let back = 0; back < k; back += 1) {
        const candidate = index[other * k + back]!;
        if (candidate < 0) break;
        if (candidate === doc) { backward = directed[other * k + back]!; break; }
      }
      if (backward > 0 && other < doc) continue;
      head.push(doc);
      tail.push(other);
      weight.push(backward > 0 ? forward + backward - forward * backward : forward);
    }
  }
  return { head: Int32Array.from(head), tail: Int32Array.from(tail), weight: Float32Array.from(weight) };
}

export interface GridProjectionOptions {
  readonly epochs: number;
  readonly startRate: number;
  /** Parts that may move; null moves all. */
  readonly movable: Uint8Array | null;
  readonly seed: number;
}

/** Stochastic layout of the graph with negative sampling (UMAP style). */
export function optimizeGridPositions(x: Float32Array, y: Float32Array, edges: GridEdges, options: GridProjectionOptions): void {
  const count = x.length;
  if (count < 2 || edges.head.length === 0) return;
  const random = createGridRandom(options.seed);
  const { head, tail, weight } = edges;
  const { movable } = options;
  let maxWeight = 0;
  for (let e = 0; e < weight.length; e += 1) if (weight[e]! > maxWeight) maxWeight = weight[e]!;
  const clip = (value: number): number => (value > CLIP ? CLIP : value < -CLIP ? -CLIP : value);
  for (let epoch = 0; epoch < options.epochs; epoch += 1) {
    const rate = options.startRate * (1 - epoch / options.epochs);
    for (let e = 0; e < head.length; e += 1) {
      if (random() * maxWeight > weight[e]!) continue;
      const i = head[e]!;
      const j = tail[e]!;
      const moveI = movable === null || movable[i] === 1;
      const moveJ = movable === null || movable[j] === 1;
      if (!moveI && !moveJ) continue;
      const dx = x[i]! - x[j]!;
      const dy = y[i]! - y[j]!;
      const d2 = dx * dx + dy * dy;
      if (d2 > 0) {
        const pow = Math.pow(d2, KERNEL_B - 1);
        const coefficient = (-2 * KERNEL_A * KERNEL_B * pow) / (1 + KERNEL_A * pow * d2);
        const gx = clip(coefficient * dx) * rate;
        const gy = clip(coefficient * dy) * rate;
        if (moveI) { x[i]! += gx; y[i]! += gy; }
        if (moveJ) { x[j]! -= gx; y[j]! -= gy; }
      }
      for (let sample = 0; sample < NEGATIVE_SAMPLES; sample += 1) {
        const other = Math.floor(random() * count);
        if (other === i) continue;
        const rx = x[i]! - x[other]!;
        const ry = y[i]! - y[other]!;
        const r2 = rx * rx + ry * ry;
        const push = r2 > 0 ? (2 * KERNEL_B) / ((0.001 + r2) * (1 + KERNEL_A * Math.pow(r2, KERNEL_B))) : 4;
        if (moveI) { x[i]! += clip(push * rx) * rate; y[i]! += clip(push * ry) * rate; }
      }
    }
  }
}
