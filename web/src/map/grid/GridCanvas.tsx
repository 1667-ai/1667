import { useEffect, useRef, type MouseEvent } from "react";
import type { SemanticGridLayout } from "../../../../shared/semantic-grid.js";
import { GROUP_COLOR_COUNT, type GridPalette } from "./grid-colors.js";
import type { GridPlan } from "./grid-geometry.js";

export interface GridCanvasProps {
  readonly layout: SemanticGridLayout;
  readonly plan: GridPlan;
  readonly palette: GridPalette;
  /** 1 for a part the group chip and the filter keep lit; `null` lights all. */
  readonly allowed: Uint8Array | null;
  /** 1 for a part on the reading line. */
  readonly lineMask: Uint8Array;
  /** The part indexes of the reading line to draw, in order; empty for none. */
  readonly drawnLine: readonly number[];
  /** Cell to part index, -1 where the cell is free. */
  readonly indexAtCell: Int32Array;
  readonly onSelect: (id: string) => void;
  readonly onAct: (id: string) => void;
}

const DIM_ALPHA = 0.16;

/** The overview: every part as one small cell of its group's color, on one
 * canvas. The cursor is a real DOM option beside it (`GridStage`), so a cursor
 * move redraws the canvas only while the reading line is drawn. */
export function GridCanvas(props: GridCanvasProps) {
  const { layout, plan, palette, allowed, lineMask, drawnLine, indexAtCell } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (canvas === null || context === null || context === undefined) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(plan.width * ratio);
    canvas.height = Math.round(plan.height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, plan.width, plan.height);
    const cell = plan.pitchX;
    const gap = cell >= 8 ? 1 : 0;
    const mark = Math.max(2, Math.round(cell * 0.36));
    const { columns, cells, groupOf } = layout;
    for (let index = 0; index < cells.length; index += 1) {
      const at = cells[index]!;
      const x = plan.padding + (at % columns) * cell;
      const y = plan.padding + Math.floor(at / columns) * cell;
      const lit = allowed === null || allowed[index] === 1;
      context.globalAlpha = lit ? 1 : DIM_ALPHA;
      context.fillStyle = palette.groups[groupOf[index]! % GROUP_COLOR_COUNT]!;
      context.fillRect(x, y, cell - gap, cell - gap);
      if (lineMask[index] === 1) {
        context.globalAlpha = lit ? 1 : DIM_ALPHA * 2;
        context.fillStyle = palette.accent;
        const inset = Math.floor((cell - gap - mark) / 2);
        context.fillRect(x + inset, y + inset, mark, mark);
      }
    }
    context.globalAlpha = 1;
    if (drawnLine.length > 1) {
      context.strokeStyle = palette.accent;
      context.globalAlpha = 0.8;
      context.lineWidth = 1.5;
      context.lineJoin = "round";
      context.beginPath();
      drawnLine.forEach((index, step) => {
        const at = cells[index]!;
        const x = plan.padding + (at % columns + 0.5) * cell - gap / 2;
        const y = plan.padding + (Math.floor(at / columns) + 0.5) * cell - gap / 2;
        if (step === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      context.stroke();
      context.globalAlpha = 1;
    }
  }, [layout, plan, palette, allowed, lineMask, drawnLine]);

  const partAt = (event: MouseEvent<HTMLCanvasElement>): string | null => {
    const current = latest.current;
    const box = event.currentTarget.getBoundingClientRect();
    const column = Math.floor((event.clientX - box.left - current.plan.padding) / current.plan.pitchX);
    const row = Math.floor((event.clientY - box.top - current.plan.padding) / current.plan.pitchY);
    if (column < 0 || row < 0 || column >= current.layout.columns || row >= current.layout.rows) return null;
    const index = current.indexAtCell[row * current.layout.columns + column]!;
    return index < 0 ? null : current.layout.ids[index]!;
  };

  return (
    <canvas
      ref={canvasRef}
      className="grid-canvas"
      aria-hidden="true"
      style={{ width: plan.width, height: plan.height }}
      onClick={(event) => {
        const id = partAt(event);
        if (id !== null) latest.current.onSelect(id);
      }}
      onDoubleClick={(event) => {
        const id = partAt(event);
        if (id !== null) latest.current.onAct(id);
      }}
    />
  );
}
