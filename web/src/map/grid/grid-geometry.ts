import type { SemanticGridLayout } from "../../../../shared/semantic-grid.js";

/** 0 is the overview (one canvas); 1 to 3 are DOM tiles of growing size. */
export type GridZoom = 0 | 1 | 2 | 3;
export const GRID_ZOOMS: readonly GridZoom[] = [0, 1, 2, 3];
export const ZOOM_LABEL: Readonly<Record<GridZoom, string>> = {
  0: "Overview",
  1: "Titles",
  2: "Excerpts",
  3: "Full tiles"
};

/** Above this many parts the grid opens at the overview. */
export const OVERVIEW_PART_THRESHOLD = 600;

export interface TileSize {
  readonly width: number;
  readonly height: number;
}

/** The tiles of zoom 1 to 3. */
const TILES: readonly [TileSize, TileSize, TileSize] = [
  { width: 112, height: 64 }, { width: 160, height: 104 }, { width: 232, height: 172 }
];
const GAP = 6;
const PADDING = 16;
const CELL_MIN = 5;
const CELL_MAX = 28;

/** Where the cells are drawn: `cell` is the pitch (tile plus gap), `size` the
 * tile itself. The overview has no gap beyond one pixel. */
export interface GridPlan {
  readonly zoom: GridZoom;
  readonly pitchX: number;
  readonly pitchY: number;
  readonly tile: TileSize;
  readonly width: number;
  readonly height: number;
  readonly padding: number;
}

export function planGrid(
  zoom: GridZoom,
  columns: number,
  rows: number,
  stage: { width: number; height: number }
): GridPlan {
  if (zoom === 0) {
    // The largest cell that fits the stage, between the two limits.
    const fit = Math.floor(Math.min((stage.width - 2 * PADDING) / columns, (stage.height - 2 * PADDING) / rows));
    const cell = Math.max(CELL_MIN, Math.min(CELL_MAX, fit));
    return {
      zoom, pitchX: cell, pitchY: cell, tile: { width: cell, height: cell },
      width: columns * cell + 2 * PADDING, height: rows * cell + 2 * PADDING, padding: PADDING
    };
  }
  const tile = TILES[zoom - 1]!;
  const pitchX = tile.width + GAP;
  const pitchY = tile.height + GAP;
  return {
    zoom, pitchX, pitchY, tile,
    width: columns * pitchX - GAP + 2 * PADDING,
    height: rows * pitchY - GAP + 2 * PADDING,
    padding: PADDING
  };
}

/** The top left corner of a cell on the surface, in pixels. */
export function cellOrigin(plan: GridPlan, columns: number, cell: number): { left: number; top: number } {
  return {
    left: plan.padding + (cell % columns) * plan.pitchX,
    top: plan.padding + Math.floor(cell / columns) * plan.pitchY
  };
}

/** A map from a cell to the index of the part in it, or -1. */
export function cellIndexes(layout: SemanticGridLayout): Int32Array {
  const result = new Int32Array(layout.columns * layout.rows).fill(-1);
  for (let index = 0; index < layout.cells.length; index += 1) result[layout.cells[index]!] = index;
  return result;
}

export type GridDirection = "up" | "down" | "left" | "right";

/** The tile nearest to `from` in a direction among the tiles `allowed` marks
 * (or all): the smallest distance along the axis plus twice the distance
 * across it. `from` when nothing lies that way. */
export function nearestInDirection(
  layout: SemanticGridLayout,
  from: number,
  direction: GridDirection,
  allowed: Uint8Array | null
): number {
  const { columns, cells } = layout;
  const fromColumn = cells[from]! % columns;
  const fromRow = Math.floor(cells[from]! / columns);
  let best = from;
  let bestCost = Infinity;
  for (let index = 0; index < cells.length; index += 1) {
    if (index === from || (allowed !== null && allowed[index] !== 1)) continue;
    const dx = (cells[index]! % columns) - fromColumn;
    const dy = Math.floor(cells[index]! / columns) - fromRow;
    let along: number;
    let across: number;
    if (direction === "left") { along = -dx; across = Math.abs(dy); }
    else if (direction === "right") { along = dx; across = Math.abs(dy); }
    else if (direction === "up") { along = -dy; across = Math.abs(dx); }
    else { along = dy; across = Math.abs(dx); }
    if (along <= 0) continue;
    const cost = along + 2 * across;
    if (cost < bestCost) {
      bestCost = cost;
      best = index;
    }
  }
  return best;
}
