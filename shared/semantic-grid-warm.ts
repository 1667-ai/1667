import type { GridNeighbours } from "./semantic-grid-neighbours.js";
import { createGridRandom, hashGridText } from "./semantic-grid-random.js";
import { GRID_FREE_SHARE, GridWindowSolver, type GridShape } from "./semantic-grid-snap.js";
import { optimizeGridPositions, type GridEdges } from "./semantic-grid-projection.js";
import type { SemanticGridLayout } from "./semantic-grid.js";

const MIN_KNOWN_SHARE = 0.5;
/** Below this share of filled cells (a large deletion) the old grid is mostly holes. */
const MIN_FILLED_SHARE = 0.5;
const WARM_EPOCHS = 40;
const WARM_RATE = 0.2;
const WINDOW_RADIUS = 4;
const LEAVE_PENALTY = 0.6;
const NEAR_CELLS = 6;

export interface WarmGridPlacement {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly cells: Int32Array;
  readonly columns: number;
  readonly rows: number;
  /** Group of each part in the previous layout, -1 for a new part. */
  readonly seedLabels: Int32Array;
  /** Titles of the parts that the previous layout already has. */
  readonly titles: ReadonlyMap<string, string>;
}

/** A warm start: known parts keep their cell; each new part goes to a free
 *  cell near its neighbours. Returns null when too few parts are known, or
 *  when they would leave the old grid mostly empty. */
export function placeWarmGrid(
  previous: SemanticGridLayout,
  ids: readonly string[],
  neighbours: GridNeighbours,
  edges: GridEdges,
  seed: number
): WarmGridPlacement | null {
  const count = ids.length;
  const capacity = previous.columns * previous.rows;
  const previousIndex = new Map<string, number>();
  previous.ids.forEach((id, index) => previousIndex.set(id, index));
  const known = new Int32Array(count).fill(-1);
  let knownCount = 0;
  const taken = new Set<number>();
  for (let part = 0; part < count; part += 1) {
    const index = previousIndex.get(ids[part]!);
    if (index === undefined || previous.cells[index]! >= capacity || taken.has(previous.cells[index]!)) continue;
    taken.add(previous.cells[index]!);
    known[part] = index;
    knownCount += 1;
  }
  if (knownCount === 0 || knownCount < count * MIN_KNOWN_SHARE || previous.groups.length === 0) return null;
  if (count < capacity * MIN_FILLED_SHARE) return null;

  const columns = previous.columns;
  const rows = count > capacity ? Math.ceil((count * (1 + GRID_FREE_SHARE)) / columns) : previous.rows;
  const shape: GridShape = { columns, rows };
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const cells = new Int32Array(count).fill(-1);
  const seedLabels = new Int32Array(count).fill(-1);
  const titles = new Map<string, string>();
  const movable = new Uint8Array(count);
  for (let part = 0; part < count; part += 1) {
    const index = known[part]!;
    if (index < 0) { movable[part] = 1; continue; }
    x[part] = previous.x[index]!;
    y[part] = previous.y[index]!;
    cells[part] = previous.cells[index]!;
    seedLabels[part] = previous.groupOf[index]!;
    titles.set(ids[part]!, previous.titles[index]!);
  }

  // Targets in cell units: known parts stay; new parts go to their neighbours.
  const tx = new Float32Array(count);
  const ty = new Float32Array(count);
  let lastKnown = -1;
  const newParts: number[] = [];
  for (let part = 0; part < count; part += 1) {
    if (known[part]! >= 0) {
      tx[part] = cells[part]! % columns;
      ty[part] = Math.floor(cells[part]! / columns);
      lastKnown = part;
      continue;
    }
    newParts.push(part);
    const k = neighbours.k;
    let anchor = -1;
    for (let slot = 0; slot < k; slot += 1) {
      const other = neighbours.index[part * k + slot]!;
      if (other < 0) break;
      if (known[other]! >= 0) { anchor = other; break; }
    }
    if (anchor < 0) {
      // No word in common with a known part: sit next to the previous part in order.
      const fallback = lastKnown >= 0 ? lastKnown : cells.findIndex((cell) => cell >= 0);
      const random = createGridRandom(hashGridText(ids[part]!));
      x[part] = x[fallback]! + (random() - 0.5);
      y[part] = y[fallback]! + (random() - 0.5);
      tx[part] = (cells[fallback]! % columns) + (random() - 0.5) * 2;
      ty[part] = Math.floor(cells[fallback]! / columns) + (random() - 0.5) * 2;
      continue;
    }
    let weight = 0;
    let sumX = 0;
    let sumY = 0;
    let sumColumn = 0;
    let sumRow = 0;
    const anchorColumn = cells[anchor]! % columns;
    const anchorRow = Math.floor(cells[anchor]! / columns);
    for (let slot = 0; slot < k; slot += 1) {
      const other = neighbours.index[part * k + slot]!;
      if (other < 0) break;
      if (known[other]! < 0) continue;
      const column = cells[other]! % columns;
      const row = Math.floor(cells[other]! / columns);
      if (Math.max(Math.abs(column - anchorColumn), Math.abs(row - anchorRow)) > NEAR_CELLS) continue;
      const w = neighbours.similarity[part * k + slot]!;
      weight += w; sumX += w * x[other]!; sumY += w * y[other]!; sumColumn += w * column; sumRow += w * row;
    }
    x[part] = sumX / weight; y[part] = sumY / weight;
    tx[part] = sumColumn / weight; ty[part] = sumRow / weight;
  }

  // A few gentle epochs let the new parts find their place among fixed ones.
  const head: number[] = [];
  const tail: number[] = [];
  const weight: number[] = [];
  for (let e = 0; e < edges.head.length; e += 1) {
    const a = edges.head[e]!;
    const b = edges.tail[e]!;
    if (movable[a] === 0 && movable[b] === 0) continue;
    head.push(movable[a] === 1 ? a : b);
    tail.push(movable[a] === 1 ? b : a);
    weight.push(edges.weight[e]!);
  }
  optimizeGridPositions(x, y, { head: Int32Array.from(head), tail: Int32Array.from(tail), weight: Float32Array.from(weight) }, { epochs: WARM_EPOCHS, startRate: WARM_RATE, movable, seed });

  // Each new part takes the free cell nearest to its target.
  const occupied = new Uint8Array(columns * rows);
  for (let part = 0; part < count; part += 1) if (cells[part]! >= 0) occupied[cells[part]!] = 1;
  for (const part of newParts) {
    const cell = nearestFreeCell(occupied, columns, rows, Math.round(tx[part]!), Math.round(ty[part]!));
    occupied[cell] = 1;
    cells[part] = cell;
  }

  // Exact assignment in a window around each new part lets old parts shift one cell to make room.
  const home = new Int32Array(count).fill(-1);
  for (let part = 0; part < count; part += 1) if (known[part]! >= 0) home[part] = cells[part]!;
  const windows = new GridWindowSolver(cells, tx, ty, shape, { home, leavePenalty: LEAVE_PENALTY, graph: null });
  for (const part of newParts) {
    const column = cells[part]! % columns;
    const row = Math.floor(cells[part]! / columns);
    const left = Math.max(0, Math.min(columns - 2 * WINDOW_RADIUS, column - WINDOW_RADIUS));
    const top = Math.max(0, Math.min(rows - 2 * WINDOW_RADIUS, row - WINDOW_RADIUS));
    windows.beginWindow();
    for (let j = top; j < Math.min(rows, top + 2 * WINDOW_RADIUS); j += 1) for (let i = left; i < Math.min(columns, left + 2 * WINDOW_RADIUS); i += 1) windows.addCell(i, j);
    windows.solveWindow();
  }
  return { x, y, cells, columns, rows, seedLabels, titles };
}

function nearestFreeCell(occupied: Uint8Array, columns: number, rows: number, column: number, row: number): number {
  const startColumn = Math.min(columns - 1, Math.max(0, column));
  const startRow = Math.min(rows - 1, Math.max(0, row));
  const limit = Math.max(columns, rows);
  for (let radius = 0; radius <= limit; radius += 1) {
    let best = -1;
    let bestDistance = Infinity;
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const x = startColumn + dx;
        const y = startRow + dy;
        if (x < 0 || y < 0 || x >= columns || y >= rows || occupied[y * columns + x] === 1) continue;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) { bestDistance = distance; best = y * columns + x; }
      }
    }
    if (best >= 0) return best;
  }
  return occupied.indexOf(0);
}
