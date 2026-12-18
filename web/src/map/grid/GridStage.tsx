import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { SemanticGridLayout } from "../../../../shared/semantic-grid.js";
import { GridCanvas } from "./GridCanvas.js";
import { GridProbes } from "./GridProbes.js";
import { GridTile } from "./GridTile.js";
import { useGridPalette, useThemeVersion } from "./grid-colors.js";
import { DEFAULT_GRID_METRICS, cellIndexes, planGrid, readGridMetrics, type GridMetrics, type GridZoom } from "./grid-geometry.js";
import { useGridWindow } from "./useGridWindow.js";

export interface GridStageProps {
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly layout: SemanticGridLayout;
  /** Each part's opening words, by part index. */
  readonly texts: readonly string[];
  readonly zoom: GridZoom;
  readonly allowed: Uint8Array | null;
  readonly lineMask: Uint8Array;
  /** The part indexes of the reading line to draw, in order; empty for none. */
  readonly drawnLine: readonly number[];
  readonly cursorIndex: number;
  readonly domPrefix: string;
  readonly busy: boolean;
  readonly onSelect: (id: string) => void;
  readonly onAct: (id: string) => void;
}

/**
 * The scrolling listbox of the grid: the overview canvas or the windowed DOM
 * tiles, the reading line, and the cursor. It holds keyboard focus and names
 * the cursor with `aria-activedescendant`, as the map's lists do.
 */
export function GridStage(props: GridStageProps) {
  const { stageRef, layout, texts, zoom, allowed, cursorIndex } = props;
  const [metrics, setMetrics] = useState<GridMetrics>(DEFAULT_GRID_METRICS);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const probesRef = useRef<HTMLDivElement>(null);
  const themeVersion = useThemeVersion();
  const palette = useGridPalette(probesRef, themeVersion);
  const indexAtCell = useMemo(() => cellIndexes(layout), [layout]);
  const plan = useMemo(
    () => planGrid(metrics, zoom, layout.columns, layout.rows, size),
    [metrics, zoom, layout.columns, layout.rows, size]
  );
  const visible = useGridWindow(stageRef, plan, layout.columns, layout.rows, zoom > 0);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (stage === null) return undefined;
    setMetrics(readGridMetrics(stage));
    const measure = (): void => {
      setSize((previous) => (
        previous.width === stage.clientWidth && previous.height === stage.clientHeight
          ? previous
          : { width: stage.clientWidth, height: stage.clientHeight }
      ));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stageRef]);

  // Only a cursor that moved, or a zoom that changed, scrolls the stage: a
  // new layout must not pull the reader back from where they scrolled.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (stage === null || cursorIndex < 0) return;
    const cell = layout.cells[cursorIndex]!;
    const left = plan.padding + (cell % layout.columns) * plan.pitchX;
    const top = plan.padding + Math.floor(cell / layout.columns) * plan.pitchY;
    const marginX = plan.pitchX;
    const marginY = plan.pitchY;
    if (left - marginX < stage.scrollLeft) stage.scrollLeft = Math.max(0, left - marginX);
    else if (left + plan.tile.width + marginX > stage.scrollLeft + stage.clientWidth) {
      stage.scrollLeft = left + plan.tile.width + marginX - stage.clientWidth;
    }
    if (top - marginY < stage.scrollTop) stage.scrollTop = Math.max(0, top - marginY);
    else if (top + plan.tile.height + marginY > stage.scrollTop + stage.clientHeight) {
      stage.scrollTop = top + plan.tile.height + marginY - stage.clientHeight;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorIndex, plan.zoom, plan.pitchX, plan.pitchY]);

  const domId = (index: number): string => `${props.domPrefix}-cell-${index}`;
  const label = (index: number): string => (
    `${layout.titles[index] || "Part"}, ${layout.groups[layout.groupOf[index]!]?.name ?? "Other"}. ${texts[index] ?? ""}`
  );
  const groupName = (index: number): string => layout.groups[layout.groupOf[index]!]?.name ?? "Other";
  const total = layout.ids.length;

  let content: ReactNode;
  if (zoom === 0) {
    const cursorCell = cursorIndex < 0 ? null : layout.cells[cursorIndex]!;
    content = (
      <>
        <GridCanvas
          layout={layout}
          plan={plan}
          palette={palette}
          allowed={allowed}
          lineMask={props.lineMask}
          drawnLine={props.drawnLine}
          indexAtCell={indexAtCell}
          onSelect={props.onSelect}
          onAct={props.onAct}
        />
        {cursorCell !== null && (
          <div
            id={domId(cursorIndex)}
            className="grid-cursor"
            role="option"
            aria-selected="true"
            aria-label={label(cursorIndex)}
            aria-setsize={total}
            aria-posinset={cursorIndex + 1}
            style={{
              left: plan.padding + (cursorCell % layout.columns) * plan.pitchX - 1,
              top: plan.padding + Math.floor(cursorCell / layout.columns) * plan.pitchY - 1,
              width: plan.tile.width + 2,
              height: plan.tile.height + 2
            }}
          />
        )}
      </>
    );
  } else {
    const tiles: ReactNode[] = [];
    const push = (index: number): void => {
      const cell = layout.cells[index]!;
      tiles.push(
        <GridTile
          key={layout.ids[index]!}
          id={layout.ids[index]!}
          left={plan.padding + (cell % layout.columns) * plan.pitchX}
          top={plan.padding + Math.floor(cell / layout.columns) * plan.pitchY}
          width={plan.tile.width}
          height={plan.tile.height}
          zoom={zoom}
          title={layout.titles[index] || "Part"}
          text={texts[index] ?? ""}
          group={layout.groupOf[index]!}
          groupName={groupName(index)}
          selected={index === cursorIndex}
          dimmed={allowed !== null && allowed[index] !== 1}
          onLine={props.lineMask[index] === 1}
          domId={domId(index)}
          position={index + 1}
          size={total}
          onSelect={props.onSelect}
          onAct={props.onAct}
        />
      );
    };
    let cursorDrawn = false;
    for (let row = visible.firstRow; row < visible.lastRow; row += 1) {
      for (let column = visible.firstColumn; column < visible.lastColumn; column += 1) {
        const index = indexAtCell[row * layout.columns + column]!;
        if (index < 0) continue;
        if (index === cursorIndex) cursorDrawn = true;
        push(index);
      }
    }
    // The cursor's tile is always in the DOM, so the listbox can name it.
    if (cursorIndex >= 0 && !cursorDrawn) push(cursorIndex);
    content = (
      <>
        {tiles}
        {props.drawnLine.length > 1 && (
          <svg className="grid-line" width={plan.width} height={plan.height} aria-hidden="true">
            <polyline
              points={props.drawnLine.map((index) => {
                const cell = layout.cells[index]!;
                const x = plan.padding + (cell % layout.columns) * plan.pitchX + plan.tile.width / 2;
                const y = plan.padding + Math.floor(cell / layout.columns) * plan.pitchY + plan.tile.height / 2;
                return `${Math.round(x)},${Math.round(y)}`;
              }).join(" ")}
            />
          </svg>
        )}
      </>
    );
  }

  return (
    <div
      ref={props.stageRef}
      className="grid-stage"
      role="listbox"
      aria-label="Story grid"
      aria-busy={props.busy}
      aria-activedescendant={cursorIndex >= 0 ? domId(cursorIndex) : undefined}
      tabIndex={0}
    >
      <div key={zoom} className="grid-surface" role="presentation" style={{ width: plan.width, height: plan.height }}>
        {content}
      </div>
      <GridProbes ref={probesRef} />
    </div>
  );
}
