import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useScrollUpdate } from "../useScrollUpdate.js";
import type { GridPlan } from "./grid-geometry.js";

/** Cells past the viewport that are drawn anyway, so a fast scroll never
 * shows a blank edge. */
const OVERSCAN = 2;

export interface GridWindow {
  readonly firstColumn: number;
  readonly lastColumn: number;
  readonly firstRow: number;
  readonly lastRow: number;
}

const EMPTY: GridWindow = { firstColumn: 0, lastColumn: 0, firstRow: 0, lastRow: 0 };

/**
 * The cells near the viewport of the stage, in two dimensions (the sibling of
 * `map/useVirtualRows.ts`): scroll is read at most once per animation frame,
 * and state changes only when the range changes. `lastColumn` and `lastRow`
 * are exclusive.
 */
export function useGridWindow(
  stageRef: RefObject<HTMLDivElement | null>,
  plan: GridPlan,
  columns: number,
  rows: number,
  enabled: boolean
): GridWindow {
  const [range, setRange] = useState<GridWindow>(EMPTY);
  const latest = useRef({ plan, columns, rows, enabled });
  latest.current = { plan, columns, rows, enabled };

  const update = useCallback(() => {
    const stage = stageRef.current;
    const current = latest.current;
    if (stage === null || !current.enabled) return;
    const { pitchX, pitchY, padding } = current.plan;
    const left = Math.max(0, stage.scrollLeft - padding);
    const top = Math.max(0, stage.scrollTop - padding);
    const next: GridWindow = {
      firstColumn: Math.max(0, Math.floor(left / pitchX) - OVERSCAN),
      lastColumn: Math.min(current.columns, Math.ceil((left + stage.clientWidth) / pitchX) + OVERSCAN),
      firstRow: Math.max(0, Math.floor(top / pitchY) - OVERSCAN),
      lastRow: Math.min(current.rows, Math.ceil((top + stage.clientHeight) / pitchY) + OVERSCAN)
    };
    setRange((previous) => (
      previous.firstColumn === next.firstColumn && previous.lastColumn === next.lastColumn
      && previous.firstRow === next.firstRow && previous.lastRow === next.lastRow ? previous : next
    ));
  }, [stageRef]);

  useLayoutEffect(update, [update, plan, columns, rows, enabled]);

  useScrollUpdate(stageRef, update);

  return range;
}
