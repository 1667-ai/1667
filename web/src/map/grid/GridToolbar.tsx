import type { SemanticGridGroup } from "../../../../shared/semantic-grid.js";
import { Icon, ICONS } from "../../ui/icons.js";
import { GROUP_COLOR_COUNT } from "./grid-colors.js";
import { GRID_ZOOMS, ZOOM_LABEL, type GridZoom } from "./grid-geometry.js";

export interface GridToolbarProps {
  readonly groups: readonly SemanticGridGroup[];
  readonly partCount: number;
  /** The chosen group chip, or null for "All parts". */
  readonly group: number | null;
  readonly onGroup: (group: number | null) => void;
  readonly filter: string;
  readonly onFilter: (text: string) => void;
  readonly onFilterEscape: () => void;
  /** "12 of 340 parts" while a chip or the filter dims tiles, else null. */
  readonly matchText: string | null;
  readonly line: boolean;
  readonly onLine: (on: boolean) => void;
  readonly zoom: GridZoom;
  readonly onZoom: (zoom: GridZoom) => void;
}

/** The row under the map header: group chips, the filter, the reading line
 * toggle and the zoom buttons. */
export function GridToolbar(props: GridToolbarProps) {
  const { groups, group, zoom } = props;
  const first = GRID_ZOOMS[0]!;
  const last = GRID_ZOOMS[GRID_ZOOMS.length - 1]!;
  return (
    <div className="grid-toolbar">
      <div className="grid-groups" role="group" aria-label="Groups">
        <button
          type="button"
          className="chip-btn grid-chip"
          aria-pressed={group === null}
          title="Show every part"
          onClick={() => props.onGroup(null)}
        >
          All parts <span className="grid-chip-count">{props.partCount.toLocaleString()}</span>
        </button>
        {groups.map((entry, index) => (
          <button
            key={`${index}-${entry.name}`}
            type="button"
            className={`chip-btn grid-chip grid-g${index % GROUP_COLOR_COUNT}`}
            aria-pressed={group === index}
            title="Dim the other groups"
            onClick={() => props.onGroup(group === index ? null : index)}
          >
            <span className="grid-dot" aria-hidden="true" />
            {entry.name} <span className="grid-chip-count">{entry.size.toLocaleString()}</span>
          </button>
        ))}
      </div>
      <div className="grid-controls">
        <label className="grid-filter">
          <Icon path={ICONS.search} />
          <input
            className="grid-filter-input"
            type="text"
            value={props.filter}
            placeholder="Filter parts"
            aria-label="Filter parts"
            title="Dim the parts that do not match (Esc clears)"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => props.onFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              props.onFilterEscape();
            }}
          />
          {props.matchText !== null && <span className="map-meta grid-match" role="status">{props.matchText}</span>}
        </label>
        <button
          type="button"
          className="btn btn-ghost btn-small"
          aria-pressed={props.line}
          title="Draw the line you are reading"
          onClick={() => props.onLine(!props.line)}
        >
          Reading line
        </button>
        <div className="grid-zoom" role="group" aria-label="Zoom">
          <button
            type="button"
            className="icon-btn"
            title="Smaller tiles"
            aria-label="Zoom out"
            disabled={zoom === first}
            onClick={() => props.onZoom((zoom - 1) as GridZoom)}
          >
            <Icon path={ICONS.minus} />
          </button>
          <span className="map-meta grid-zoom-label">{ZOOM_LABEL[zoom]}</span>
          <button
            type="button"
            className="icon-btn"
            title="Larger tiles"
            aria-label="Zoom in"
            disabled={zoom === last}
            onClick={() => props.onZoom((zoom + 1) as GridZoom)}
          >
            <Icon path={ICONS.plus} />
          </button>
        </div>
      </div>
    </div>
  );
}
