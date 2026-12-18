import { memo } from "react";
import { GROUP_COLOR_COUNT } from "./grid-colors.js";

export interface GridTileProps {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly zoom: 1 | 2 | 3;
  readonly title: string;
  readonly text: string;
  readonly group: number;
  readonly groupName: string;
  readonly selected: boolean;
  readonly dimmed: boolean;
  readonly onLine: boolean;
  readonly domId: string;
  readonly position: number;
  readonly size: number;
  readonly onSelect: (id: string) => void;
  readonly onAct: (id: string) => void;
}

/** One part as a tile: its title in the mono face, then its opening words.
 * Memoized like the map's rows, so a cursor move redraws two tiles. */
export const GridTile = memo(function GridTile(props: GridTileProps) {
  const { id, text, title, group, groupName } = props;
  const classes = [
    "grid-tile", `grid-tile-${props.zoom}`, `grid-g${group % GROUP_COLOR_COUNT}`,
    props.dimmed ? "grid-tile-dim" : "", props.onLine ? "grid-tile-line" : ""
  ].filter((name) => name.length > 0).join(" ");
  return (
    <div
      id={props.domId}
      className={classes}
      role="option"
      aria-selected={props.selected}
      data-dimmed={props.dimmed ? "true" : undefined}
      aria-label={`${title}, ${groupName}. ${text}`}
      aria-setsize={props.size}
      aria-posinset={props.position}
      style={{ left: props.left, top: props.top, width: props.width, height: props.height }}
      onClick={() => props.onSelect(id)}
      onDoubleClick={() => props.onAct(id)}
    >
      <span className="grid-tile-title">{title}</span>
      <span className="grid-tile-text">{text}</span>
    </div>
  );
});
