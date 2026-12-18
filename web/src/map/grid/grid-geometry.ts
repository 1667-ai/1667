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

/** Every number comes from the `--grid-*` tokens in `map-grid.css`, read once
 * from the stage, so CSS stays the one place the sizes live. */
export interface GridMetrics {
  readonly tiles: readonly [TileSize, TileSize, TileSize];
  readonly gap: number;
  readonly padding: number;
  readonly cellMin: number;
  readonly cellMax: number;
}

export const DEFAULT_GRID_METRICS: GridMetrics = {
  tiles: [{ width: 112, height: 64 }, { width: 160, height: 104 }, { width: 232, height: 172 }],
  gap: 6,
  padding: 16,
  cellMin: 5,
  cellMax: 28
};

function token(style: CSSStyleDeclaration, name: string, fallback: number): number {
  const value = Number.parseFloat(style.getPropertyValue(name));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function readGridMetrics(element: Element): GridMetrics {
  const style = getComputedStyle(element);
  const tile = (level: 1 | 2 | 3): TileSize => ({
    width: token(style, `--grid-tile-${level}-width`, DEFAULT_GRID_METRICS.tiles[level - 1]!.width),
    height: token(style, `--grid-tile-${level}-height`, DEFAULT_GRID_METRICS.tiles[level - 1]!.height)
  });
  return {
    tiles: [tile(1), tile(2), tile(3)],
    gap: token(style, "--grid-gap", DEFAULT_GRID_METRICS.gap),
    padding: token(style, "--grid-padding", DEFAULT_GRID_METRICS.padding),
    cellMin: token(style, "--grid-cell-min", DEFAULT_GRID_METRICS.cellMin),
    cellMax: token(style, "--grid-cell-max", DEFAULT_GRID_METRICS.cellMax)
  };
}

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

/** The overview's cell edge: the largest that fits the stage, 5 to 28 px. */
export function overviewCell(metrics: GridMetrics, columns: number, rows: number, stage: { width: number; height: number }): number {
  const fit = Math.floor(Math.min(
    (stage.width - 2 * metrics.padding) / columns,
    (stage.height - 2 * metrics.padding) / rows
  ));
  return Math.max(metrics.cellMin, Math.min(metrics.cellMax, fit));
}

export function planGrid(
  metrics: GridMetrics,
  zoom: GridZoom,
  columns: number,
  rows: number,
  stage: { width: number; height: number }
): GridPlan {
  const { padding } = metrics;
  if (zoom === 0) {
    const cell = overviewCell(metrics, columns, rows, stage);
    return {
      zoom, pitchX: cell, pitchY: cell, tile: { width: cell, height: cell },
      width: columns * cell + 2 * padding, height: rows * cell + 2 * padding, padding
    };
  }
  const tile = metrics.tiles[zoom - 1]!;
  const pitchX = tile.width + metrics.gap;
  const pitchY = tile.height + metrics.gap;
  return {
    zoom, pitchX, pitchY, tile,
    width: columns * pitchX - metrics.gap + 2 * padding,
    height: rows * pitchY - metrics.gap + 2 * padding,
    padding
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
