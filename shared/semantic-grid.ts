export interface SemanticGridPart { readonly id: string; readonly text: string }
export interface SemanticGridFact { readonly name: string; readonly keys: readonly string[] }
export interface SemanticGridGroup { readonly name: string; readonly size: number }

export interface SemanticGridLayout {
  /** Part ids; index i is the same part in every array below. */
  readonly ids: readonly string[];
  readonly columns: number;
  readonly rows: number;
  /** row * columns + column, unique for each part. */
  readonly cells: Int32Array;
  /** Index into `groups`. */
  readonly groupOf: Uint8Array;
  /** Largest group first on a fresh layout; order and names stay on a warm start where the group is the same. At most MAX_GRID_GROUPS. */
  readonly groups: readonly SemanticGridGroup[];
  /** A short title (one or two words) for each tile. */
  readonly titles: readonly string[];
  /** Hash of each part's text: a part whose text changed is placed and titled again. */
  readonly textHashes: Uint32Array;
  /** Hash of the Facts that the names and titles come from. */
  readonly factsHash: number;
  /** Parts in the last layout that was not a warm start. */
  readonly freshCount: number;
}

export interface SemanticGridInput {
  readonly parts: readonly SemanticGridPart[];
  readonly facts: readonly SemanticGridFact[];
  /** The layout to stay close to, or null. */
  readonly previous: SemanticGridLayout | null;
}

export const MIN_GRID_PARTS = 20;
export const MAX_GRID_GROUPS = 8;

import { chooseGridGroupCount, clusterGridParts, smoothGroupsOnGrid } from "./semantic-grid-clusters.js";
import { scanGridFactHits } from "./semantic-grid-facts.js";
import { nameGridGroups, titleGridParts } from "./semantic-grid-names.js";
import { findGridNeighbours } from "./semantic-grid-neighbours.js";
import { buildGridEdges, optimizeGridPositions } from "./semantic-grid-projection.js";
import { createGridRandom, hashGridText } from "./semantic-grid-random.js";
import { bisectGridCells, buildNeighbourAdjacency, chooseGridShape, planeToGridTargets, refineGridCells } from "./semantic-grid-snap.js";
import { buildGridTextModel } from "./semantic-grid-text.js";
import { placeWarmGrid } from "./semantic-grid-warm.js";

const SEED = 1667;
/** How hard the neighbour graph pulls parts together in the snap, against the plane positions. */
const GRAPH_PULL = 32;

function epochsFor(count: number): number {
  return count <= 1500 ? 150 : count <= 6000 ? 120 : 80;
}

/** Pure, deterministic (seeded), synchronous. Structured-clone-safe input and output. */
export function createSemanticGrid(input: SemanticGridInput): SemanticGridLayout {
  const count = input.parts.length;
  const ids = input.parts.map((part) => part.id);
  const factsHash = hashGridText(JSON.stringify(input.facts.map((fact) => [fact.name, fact.keys])));
  if (count === 0) {
    return { ids, columns: 1, rows: 1, cells: new Int32Array(0), groupOf: new Uint8Array(0), groups: [], titles: [], textHashes: new Uint32Array(0), factsHash, freshCount: 0 };
  }
  const texts = input.parts.map((part) => part.text);
  const textHashes = Uint32Array.from(texts, hashGridText);
  const model = buildGridTextModel(texts);
  const neighbours = findGridNeighbours(model);
  const hits = scanGridFactHits(texts, input.facts);
  const warm = input.previous === null ? null : placeWarmGrid(input.previous, ids, textHashes, neighbours);

  let cells: Int32Array;
  let columns: number;
  let rows: number;
  let labels: Int32Array;
  let groupCount: number;
  let scores: Float32Array;
  let seedGroups: readonly SemanticGridGroup[] | null = null;
  if (warm === null) {
    groupCount = chooseGridGroupCount(count, MAX_GRID_GROUPS);
    ({ labels, scores } = clusterGridParts(model, neighbours, groupCount, null));
    fillOrphanLabels(labels, null);
    const { x, y } = initialPositions(labels, ids, groupCount);
    optimizeGridPositions(x, y, buildGridEdges(neighbours, count), { epochs: epochsFor(count), seed: SEED });
    const shape = chooseGridShape(count);
    ({ columns, rows } = shape);
    cells = bisectGridCells(x, y, shape);
    const { tx, ty } = planeToGridTargets(x, y, shape);
    const adjacency = buildNeighbourAdjacency(neighbours, count);
    refineGridCells(cells, tx, ty, shape, { home: null, leavePenalty: 0, graph: { adjacency, pull: GRAPH_PULL } });
  } else {
    ({ cells, columns, rows } = warm);
    const previous = input.previous!;
    groupCount = previous.groups.length;
    seedGroups = previous.groups;
    ({ labels, scores } = clusterGridParts(model, neighbours, groupCount, warm.seedLabels));
    fillOrphanLabels(labels, warm.seedLabels);
  }
  smoothGroupsOnGrid(labels, scores, groupCount, cells, columns, rows);

  // Largest group first on a fresh layout; a warm start keeps the slots.
  const size = new Int32Array(groupCount);
  for (let part = 0; part < count; part += 1) size[labels[part]!]! += 1;
  // Changed Facts name the groups and tiles again, but every tile keeps its place.
  const keepNames = warm !== null && input.previous!.factsHash === factsHash;
  const names = keepNames ? seedGroups!.map((group) => group.name) : nameGridGroups(labels, groupCount, model, hits);
  let order = Array.from({ length: groupCount }, (_, group) => group);
  if (seedGroups === null) order = order.sort((a, b) => size[b]! - size[a]! || a - b);
  order = order.filter((group) => size[group]! > 0);
  const slotOf = new Int32Array(groupCount).fill(0);
  order.forEach((group, slot) => { slotOf[group] = slot; });
  const groupOf = new Uint8Array(count);
  for (let part = 0; part < count; part += 1) groupOf[part] = slotOf[labels[part]!]!;
  const groups = order.map((group) => ({ name: names[group]!, size: size[group]! }));

  const titles: string[] = new Array<string>(count).fill("");
  const known = keepNames ? warm!.titles : null;
  const untitled: number[] = [];
  for (let part = 0; part < count; part += 1) {
    const reused = known?.get(ids[part]!);
    if (reused !== undefined) titles[part] = reused;
    else untitled.push(part);
  }
  titleGridParts({ texts, labels: Int32Array.from(groupOf), groupCount: groups.length, model, neighbours, hits, untitled }, titles);
  return { ids, columns, rows, cells, groupOf, groups, titles, textHashes, factsHash, freshCount: warm === null ? count : input.previous!.freshCount };
}

/** A part without a word of its own keeps its previous group, else it joins the group of the part before it. */
function fillOrphanLabels(labels: Int32Array, previous: Int32Array | null): void {
  let last = Math.max(0, labels.find((label) => label >= 0) ?? 0);
  for (let part = 0; part < labels.length; part += 1) {
    if (labels[part]! < 0) labels[part] = previous !== null && previous[part]! >= 0 ? previous[part]! : last;
    last = labels[part]!;
  }
}

/** Group centres on a circle give the plane a global order; the layout then
 *  only has to unfold each group. A part's jitter comes from its id. */
function initialPositions(labels: Int32Array, ids: readonly string[], groupCount: number): { x: Float32Array; y: Float32Array } {
  const count = labels.length;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const radius = 4 + Math.sqrt(count) / 8;
  for (let part = 0; part < count; part += 1) {
    const random = createGridRandom(hashGridText(ids[part]!));
    const angle = (2 * Math.PI * labels[part]!) / Math.max(1, groupCount);
    const spread = 1 + Math.sqrt(count) / 20;
    x[part] = Math.cos(angle) * radius + (random() - 0.5) * 2 * spread;
    y[part] = Math.sin(angle) * radius + (random() - 0.5) * 2 * spread;
  }
  return { x, y };
}
