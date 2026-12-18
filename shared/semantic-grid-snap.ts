import { GridAssignmentSolver } from "./semantic-grid-assignment.js";
import type { GridNeighbours } from "./semantic-grid-neighbours.js";

export const GRID_FREE_SHARE = 0.08;
const ASPECT = 4 / 3;
const WINDOW = 8;
const MAX_PASSES = 40;
const EXTRA_PASSES_AT_STRIDE_ONE = 12;

export interface GridShape { readonly columns: number; readonly rows: number }

/** About 4:3, wider than tall, with about 8% free cells. */
export function chooseGridShape(count: number): GridShape {
  const cells = Math.max(1, Math.ceil(count * (1 + GRID_FREE_SHARE)));
  const columns = Math.max(1, Math.ceil(Math.sqrt(cells * ASPECT)));
  return { columns, rows: Math.max(1, Math.ceil(cells / columns)) };
}

/** Median split of the points, in step with the cell counts, so that every
 *  part gets a cell and the order of the plane survives. */
export function bisectGridCells(x: Float32Array, y: Float32Array, shape: GridShape): Int32Array {
  const count = x.length;
  const cells = new Int32Array(count);
  const order = new Int32Array(count);
  for (let i = 0; i < count; i += 1) order[i] = i;
  const select = (from: number, to: number, nth: number, key: Float32Array): void => {
    // Quickselect on order[from, to): afterwards order[nth] is in sorted position.
    let low = from;
    let high = to - 1;
    while (low < high) {
      const pivot = key[order[(low + high) >> 1]!]!;
      let a = low;
      let b = high;
      while (a <= b) {
        while (key[order[a]!]! < pivot) a += 1;
        while (key[order[b]!]! > pivot) b -= 1;
        if (a <= b) { const swap = order[a]!; order[a] = order[b]!; order[b] = swap; a += 1; b -= 1; }
      }
      if (nth <= b) high = b; else if (nth >= a) low = a; else return;
    }
  };
  const place = (from: number, to: number, x0: number, y0: number, width: number, height: number): void => {
    const points = to - from;
    if (points === 0) return;
    if (width === 1 && height === 1) { cells[order[from]!] = y0 * shape.columns + x0; return; }
    const splitColumns = width * 0.75 >= height;
    const sizeA = splitColumns ? width >> 1 : height >> 1;
    const cellsA = splitColumns ? sizeA * height : sizeA * width;
    const cellsAll = width * height;
    let pointsA = Math.round((points * cellsA) / cellsAll);
    pointsA = Math.max(points - (cellsAll - cellsA), Math.min(cellsA, pointsA));
    if (pointsA > 0 && pointsA < points) select(from, to, from + pointsA, splitColumns ? x : y);
    if (splitColumns) {
      place(from, from + pointsA, x0, y0, sizeA, height);
      place(from + pointsA, to, x0 + sizeA, y0, width - sizeA, height);
    } else {
      place(from, from + pointsA, x0, y0, width, sizeA);
      place(from + pointsA, to, x0, y0 + sizeA, width, height - sizeA);
    }
  };
  place(0, count, 0, 0, shape.columns, shape.rows);
  return cells;
}

/** Map plane positions onto the grid rectangle, by percentile so a few
 *  far points do not squeeze the rest. */
export function planeToGridTargets(x: Float32Array, y: Float32Array, shape: GridShape): { tx: Float32Array; ty: Float32Array } {
  const count = x.length;
  const scale = (values: Float32Array, size: number): Float32Array => {
    const sorted = Float32Array.from(values).sort();
    const low = sorted[Math.floor((count - 1) * 0.01)]!;
    const high = sorted[Math.ceil((count - 1) * 0.99)]!;
    const span = high - low || 1;
    const out = new Float32Array(count);
    for (let i = 0; i < count; i += 1) out[i] = Math.min(size - 1, Math.max(0, ((values[i]! - low) / span) * (size - 1)));
    return out;
  };
  return { tx: scale(x, shape.columns), ty: scale(y, shape.rows) };
}

/** The neighbour graph in row form, both directions of every edge. */
export interface GridAdjacency {
  readonly start: Int32Array;
  readonly other: Int32Array;
  readonly weight: Float32Array;
}

export function buildGridAdjacency(count: number, head: Int32Array, tail: Int32Array, weight: Float32Array): GridAdjacency {
  const start = new Int32Array(count + 1);
  for (let e = 0; e < head.length; e += 1) { start[head[e]! + 1]! += 1; start[tail[e]! + 1]! += 1; }
  for (let part = 0; part < count; part += 1) start[part + 1]! += start[part]!;
  const fill = start.slice(0, count);
  const other = new Int32Array(start[count]!);
  const out = new Float32Array(start[count]!);
  for (let e = 0; e < head.length; e += 1) {
    const a = head[e]!;
    const b = tail[e]!;
    other[fill[a]!] = b; out[fill[a]!++] = weight[e]!;
    other[fill[b]!] = a; out[fill[b]!++] = weight[e]!;
  }
  return { start, other, weight: out };
}

/** Edges of the nearest-neighbour lists, weighted by the squared cosine so that near-copies pull hardest. */
export function buildNeighbourAdjacency(neighbours: GridNeighbours, count: number): GridAdjacency {
  const { k, index, similarity } = neighbours;
  const head: number[] = [];
  const tail: number[] = [];
  const weight: number[] = [];
  for (let part = 0; part < count; part += 1) {
    for (let slot = 0; slot < k; slot += 1) {
      const other = index[part * k + slot]!;
      if (other < 0) break;
      head.push(part);
      tail.push(other);
      weight.push(similarity[part * k + slot]! ** 2);
    }
  }
  return buildGridAdjacency(count, Int32Array.from(head), Int32Array.from(tail), Float32Array.from(weight));
}

export interface GridRefinementOptions {
  /** Added to the cost of a part that leaves `home` (warm start); null for none. */
  readonly home: Int32Array | null;
  readonly leavePenalty: number;
  /** Pull of the neighbour graph, in cell units squared per unit weight; null for none. */
  readonly graph: { readonly adjacency: GridAdjacency; readonly pull: number } | null;
}

/** A neighbour farther than this counts as this far: one wrong edge must not drag a part across the grid. */
const MAX_GRAPH_DISTANCE_SQUARED = 36;

/** Exact assignment of the parts in one window of cells. */
export class GridWindowSolver {
  readonly owner: Int32Array;
  private readonly solver = new GridAssignmentSolver(WINDOW * WINDOW);
  private readonly cost = new Float64Array(WINDOW * WINDOW * WINDOW * WINDOW);
  private readonly windowCells = new Int32Array(WINDOW * WINDOW);
  private readonly windowParts = new Int32Array(WINDOW * WINDOW);
  private readonly result = new Int32Array(WINDOW * WINDOW);
  private readonly slotOf: Int32Array;
  cellTotal = 0;
  partTotal = 0;

  constructor(
    readonly cells: Int32Array,
    readonly tx: Float32Array,
    readonly ty: Float32Array,
    readonly shape: GridShape,
    readonly options: GridRefinementOptions
  ) {
    this.owner = new Int32Array(shape.columns * shape.rows).fill(-1);
    for (let part = 0; part < cells.length; part += 1) this.owner[cells[part]!] = part;
    this.slotOf = new Int32Array(cells.length).fill(-1);
  }

  beginWindow(): void { this.cellTotal = 0; this.partTotal = 0; }

  addCell(column: number, row: number): void {
    const cell = row * this.shape.columns + column;
    this.windowCells[this.cellTotal++] = cell;
    if (this.owner[cell]! >= 0) this.windowParts[this.partTotal++] = this.owner[cell]!;
  }

  private graphCost(part: number, column: number, row: number): number {
    const graph = this.options.graph!;
    const { start, other, weight } = graph.adjacency;
    const columns = this.shape.columns;
    let sum = 0;
    for (let at = start[part]!; at < start[part + 1]!; at += 1) {
      const cell = this.cells[other[at]!]!;
      const dx = (cell % columns) - column;
      const dy = Math.floor(cell / columns) - row;
      sum += weight[at]! * Math.min(MAX_GRAPH_DISTANCE_SQUARED, dx * dx + dy * dy);
    }
    return graph.pull * sum;
  }

  /** The objective of the window parts for a given assignment of window cells. */
  private objective(assignment: Int32Array | null): number {
    const { windowParts, windowCells, partTotal, cells, options, slotOf } = this;
    const columns = this.shape.columns;
    let total = 0;
    for (let a = 0; a < partTotal; a += 1) {
      const part = windowParts[a]!;
      const cell = assignment === null ? cells[part]! : windowCells[assignment[a]!]!;
      const column = cell % columns;
      const row = Math.floor(cell / columns);
      total += (this.tx[part]! - column) ** 2 + (this.ty[part]! - row) ** 2;
      if (options.home !== null && options.home[part]! >= 0 && cell !== options.home[part]) total += options.leavePenalty;
      if (options.graph !== null) {
        const { start, other, weight } = options.graph.adjacency;
        let sum = 0;
        for (let at = start[part]!; at < start[part + 1]!; at += 1) {
          const neighbour = other[at]!;
          const slot = slotOf[neighbour]!;
          const near = slot >= 0 && assignment !== null ? windowCells[assignment[slot]!]! : cells[neighbour]!;
          const dx = (near % columns) - column;
          const dy = Math.floor(near / columns) - row;
          sum += weight[at]! * Math.min(MAX_GRAPH_DISTANCE_SQUARED, dx * dx + dy * dy) * (slot >= 0 ? 0.5 : 1);
        }
        total += options.graph.pull * sum;
      }
    }
    return total;
  }

  /** Moves the parts when that lowers the cost; returns how many moved. */
  solveWindow(): number {
    const { cellTotal, partTotal, windowCells, windowParts, cost, cells, owner, options, slotOf } = this;
    if (partTotal < 2) return 0;
    const { columns } = this.shape;
    for (let a = 0; a < partTotal; a += 1) {
      const part = windowParts[a]!;
      slotOf[part] = a;
      for (let b = 0; b < cellTotal; b += 1) {
        const cell = windowCells[b]!;
        const column = cell % columns;
        const row = (cell - column) / columns;
        let value = (this.tx[part]! - column) ** 2 + (this.ty[part]! - row) ** 2;
        if (options.home !== null && options.home[part]! >= 0 && cell !== options.home[part]) value += options.leavePenalty;
        if (options.graph !== null) value += this.graphCost(part, column, row);
        cost[a * cellTotal + b] = value;
      }
    }
    this.solver.solve(cost, partTotal, cellTotal, this.result);
    const improved = this.objective(this.result) < this.objective(null) - 1e-9;
    for (let a = 0; a < partTotal; a += 1) slotOf[windowParts[a]!] = -1;
    if (!improved) return 0;
    for (let a = 0; a < partTotal; a += 1) owner[cells[windowParts[a]!]!] = -1;
    let moved = 0;
    for (let a = 0; a < partTotal; a += 1) {
      const part = windowParts[a]!;
      const cell = windowCells[this.result[a]!]!;
      if (cells[part] !== cell) moved += 1;
      cells[part] = cell;
      owner[cell] = part;
    }
    return moved;
  }
}

/** ShuffleSnap: exact assignment in non-overlapping 8 x 8 windows. A window
 *  takes every `stride`-th cell, and the stride shrinks by sqrt 2 per pass, so
 *  early passes fix large errors and late passes fix neighbours. */
export function refineGridCells(
  cells: Int32Array,
  tx: Float32Array,
  ty: Float32Array,
  shape: GridShape,
  options: GridRefinementOptions
): void {
  const { columns, rows } = shape;
  const windows = new GridWindowSolver(cells, tx, ty, shape, options);
  let stride = Math.max(1, Math.floor(Math.min(columns, rows) / WINDOW));
  let quietPasses = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    let moved = 0;
    const span = WINDOW * stride;
    // The lattice shifts from pass to pass, so a part on a window border gets its turn inside one.
    const shiftX = ((pass * 3) % WINDOW) * stride;
    const shiftY = ((pass * 5) % WINDOW) * stride;
    for (let blockY = -shiftY; blockY < rows; blockY += span) {
      for (let blockX = -shiftX; blockX < columns; blockX += span) {
        for (let offsetY = 0; offsetY < stride; offsetY += 1) {
          for (let offsetX = 0; offsetX < stride; offsetX += 1) {
            windows.beginWindow();
            for (let j = 0; j < WINDOW; j += 1) {
              const row = blockY + offsetY + j * stride;
              if (row < 0) continue;
              if (row >= rows) break;
              for (let i = 0; i < WINDOW; i += 1) {
                const column = blockX + offsetX + i * stride;
                if (column < 0) continue;
                if (column >= columns) break;
                windows.addCell(column, row);
              }
            }
            moved += windows.solveWindow();
          }
        }
      }
    }
    if (stride === 1) {
      quietPasses = moved === 0 ? quietPasses + 1 : 0;
      if (quietPasses >= 2 || pass >= EXTRA_PASSES_AT_STRIDE_ONE) break;
    }
    stride = Math.max(1, Math.floor(stride / Math.SQRT2));
  }
}
