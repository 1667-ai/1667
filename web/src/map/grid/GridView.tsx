import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { MIN_GRID_PARTS } from "../../../../shared/semantic-grid.js";
import type { StoryPayload } from "../../../../shared/types.js";
import { fieldHasFocus } from "../../app/keymap-dom.js";
import { MapFooter, type FooterAction } from "../MapFooter.js";
import type { NodeDetail } from "../map-view-model.js";
import { GridStage } from "./GridStage.js";
import { GridToolbar } from "./GridToolbar.js";
import {
  GRID_ZOOMS, OVERVIEW_PART_THRESHOLD, nearestInDirection, type GridDirection, type GridZoom
} from "./grid-geometry.js";
import { isGridPart } from "./grid-input.js";
import { useSemanticGrid } from "./useSemanticGrid.js";

export interface GridViewProps {
  readonly storyId: string;
  readonly payload: StoryPayload;
  readonly cursorId: string | null;
  /** Changes whenever the grid should take keyboard focus back. */
  readonly focusToken: number;
  readonly detail: NodeDetail | null;
  readonly busy: boolean;
  readonly extras: readonly FooterAction[];
  /** Filled with the arrow keys' move while the grid is on screen. */
  readonly moveRef: MutableRefObject<((direction: GridDirection) => void) | null>;
  readonly onSelect: (nodeId: string) => void;
  readonly onAct: (nodeId: string) => void;
}

/** The reading line is drawn for this many parts before and after the cursor:
 * a whole line of several hundred parts is a tangle. */
const LINE_REACH = 20;

function plural(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "part" : "parts"}`;
}

/** The fourth map view: every part of the story as a tile, placed by what its
 * words are about. The layout is made in a Web Worker (`useSemanticGrid`). */
export function GridView(props: GridViewProps) {
  const { payload, cursorId, onSelect } = props;
  const state = useSemanticGrid(props.storyId, payload);
  const prefix = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<GridZoom>(() => (payload.nodes.length > OVERVIEW_PART_THRESHOLD ? 0 : 1));
  const [chosenGroup, setGroup] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const [line, setLine] = useState(false);
  const query = useDeferredValue(filter).trim().toLowerCase();

  // While a warm start runs, the previous layout stays on screen.
  const layout = state.kind === "ready" ? state.layout : state.kind === "working" ? state.previous : null;
  // A new layout can have fewer groups than the one the chip was chosen in.
  const group = chosenGroup !== null && layout !== null && chosenGroup < layout.groups.length ? chosenGroup : null;
  const indexOfId = useMemo(
    () => new Map(layout === null ? [] : layout.ids.map((id, index) => [id, index] as const)),
    [layout]
  );
  const texts = useMemo(() => {
    const byId = new Map(payload.nodes.filter(isGridPart).map((node) => [node.id, node.preview.replace(/\s+/g, " ").trim()] as const));
    return layout === null ? [] : layout.ids.map((id) => byId.get(id) ?? "");
  }, [payload, layout]);

  const lineOrder = useMemo(() => {
    const order: number[] = [];
    for (const node of payload.path) {
      const index = indexOfId.get(node.id);
      if (index !== undefined) order.push(index);
    }
    return order;
  }, [payload, indexOfId]);
  const lineMask = useMemo(() => {
    const mask = new Uint8Array(layout?.ids.length ?? 0);
    for (const index of lineOrder) mask[index] = 1;
    return mask;
  }, [layout, lineOrder]);

  // The stretch of the line around the cursor, or around the part where the
  // cursor's own line leaves it.
  const parentOf = useMemo(() => new Map(payload.nodes.map((node) => [node.id, node.parentId] as const)), [payload]);
  const drawnLine = useMemo(() => {
    if (!line) return [];
    let id = cursorId;
    while (id !== null && lineMask[indexOfId.get(id) ?? -1] !== 1) id = parentOf.get(id) ?? null;
    const at = id === null ? 0 : lineOrder.indexOf(indexOfId.get(id)!);
    return lineOrder.slice(Math.max(0, at - LINE_REACH), at + LINE_REACH + 1);
  }, [line, cursorId, lineMask, indexOfId, parentOf, lineOrder]);

  // A chip or the filter dims the other tiles; nothing is removed or moved.
  const allowed = useMemo(() => {
    if (layout === null || (group === null && query === "")) return null;
    const mask = new Uint8Array(layout.ids.length);
    for (let index = 0; index < mask.length; index += 1) {
      const inGroup = group === null || layout.groupOf[index] === group;
      mask[index] = inGroup && (query === "" || `${layout.titles[index]} ${texts[index]}`.toLowerCase().includes(query)) ? 1 : 0;
    }
    return mask;
  }, [layout, group, query, texts]);
  const matches = useMemo(() => (allowed === null ? 0 : allowed.reduce((sum, value) => sum + value, 0)), [allowed]);

  const cursorIndex = cursorId === null ? -1 : indexOfId.get(cursorId) ?? -1;
  const latest = useRef({ layout, allowed, cursorIndex });
  latest.current = { layout, allowed, cursorIndex };
  useEffect(() => {
    props.moveRef.current = (direction) => {
      const current = latest.current;
      if (current.layout === null || current.cursorIndex < 0) return;
      const next = nearestInDirection(current.layout, current.cursorIndex, direction, current.allowed);
      if (next !== current.cursorIndex) onSelect(current.layout.ids[next]!);
    };
    return () => { props.moveRef.current = null; };
  }, [props.moveRef, onSelect]);

  const hasLayout = layout !== null;
  useEffect(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, [props.focusToken]);
  // A layout that comes later takes focus too, but not from a field the writer types in.
  useEffect(() => {
    if (!fieldHasFocus()) stageRef.current?.focus({ preventScroll: true });
  }, [hasLayout]);

  const actCursor = (): void => {
    if (cursorId !== null) props.onAct(cursorId);
  };
  if (state.kind === "small" || layout === null) {
    let message: ReactNode;
    if (state.kind === "small") {
      message = <p className="grid-message">The grid view needs at least {MIN_GRID_PARTS} parts. This story has {state.parts.toLocaleString()}.</p>;
    } else if (state.kind === "failed") {
      message = (
        <div className="grid-message">
          <p>The grid could not be made.</p>
          <button type="button" className="btn btn-ghost btn-small" onClick={state.retry}>Retry</button>
        </div>
      );
    } else {
      const count = state.kind === "working" ? state.parts : 0;
      message = <p className="grid-message" role="status">Placing {count.toLocaleString()} parts…</p>;
    }
    return (
      <>
        {message}
        <MapFooter detail={props.detail} busy={props.busy} onAct={actCursor} extras={props.extras} />
      </>
    );
  }

  const cursorGroup = cursorIndex < 0 ? null : layout.groups[layout.groupOf[cursorIndex]!]?.name ?? null;
  const detail = props.detail !== null && cursorGroup !== null
    ? { ...props.detail, name: props.detail.name === null ? cursorGroup : `${cursorGroup} · ${props.detail.name}` }
    : props.detail;
  const matchText = allowed === null ? null : `${matches.toLocaleString()} of ${plural(layout.ids.length)}`;
  const first = GRID_ZOOMS[0]!;
  return (
    <>
      <GridToolbar
        groups={layout.groups}
        partCount={layout.ids.length}
        group={group}
        onGroup={(next) => { setGroup(next); stageRef.current?.focus({ preventScroll: true }); }}
        filter={filter}
        onFilter={setFilter}
        onFilterEscape={() => { setFilter(""); stageRef.current?.focus({ preventScroll: true }); }}
        matchText={matchText}
        line={line}
        onLine={(on) => { setLine(on); stageRef.current?.focus({ preventScroll: true }); }}
        zoom={zoom}
        onZoom={(next) => { setZoom(Math.max(first, next) as GridZoom); stageRef.current?.focus({ preventScroll: true }); }}
      />
      <GridStage
        stageRef={stageRef}
        layout={layout}
        texts={texts}
        zoom={zoom}
        allowed={allowed}
        lineMask={lineMask}
        drawnLine={drawnLine}
        cursorIndex={cursorIndex}
        domPrefix={prefix}
        busy={state.kind === "working"}
        onSelect={onSelect}
        onAct={props.onAct}
      />
      <MapFooter detail={detail} busy={props.busy} onAct={actCursor} extras={props.extras} />
    </>
  );
}
