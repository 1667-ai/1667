import { conceptRows } from "../../../shared/concept-rows.js";
import type { SearchState } from "../../../shared/search-model.js";
import type { HitRows } from "../hit.js";
import type { StoryScreenState } from "../state.js";
import { fitLine, segment, truncate, type FrameComposition, type FrameLine } from "./story/frame.js";

export function renderConceptTags(
  state: StoryScreenState, search: SearchState, width: number, height: number, hitRows: HitRows
): FrameComposition {
  const { report, expanded, focused } = search.concepts!;
  const rows = conceptRows(report, state.payload, focused, search.query, expanded);
  const status = search.pending ? "Working…  esc cancels" : search.error
    || (!report.enabled ? "Analysis off · enable concept tags in Settings → Advanced"
      : !report.passages.length ? "No saved tags · choose prose to analyze"
      : !rows.length ? "No matching tags" : "Select a tag to see its passages");
  const lines: FrameLine[] = [
    [segment("  Concept tags   ", "focus / accent"), segment(search.query || "type to filter", "chrome")],
    [segment("  " + status, "chrome")]
  ];
  const capacity = Math.max(0, height - 3);
  const start = Math.max(0, search.cursor - capacity + 1);
  hitRows.length = height;
  hitRows.fill(null);
  for (let i = start; i < start + capacity; i++) {
    const row = rows[i];
    if (!row) {
      lines.push([]);
      continue;
    }
    const selected = search.cursor === i;
    const text = row.kind === "tag" ? (expanded === row.label ? "▾ " : "▸ ") + row.label + " · " + row.count
      : row.kind === "passage" ? "    " + row.label : row.label;
    const rowId = row.kind === "analyze" ? "analyze:" + row.scope + ":" + focused
      : row.kind === "tag" ? "concept:" + row.label : "passage:" + row.hit.targetId + ":" + row.label;
    hitRows[lines.length] = { target: { kind: "list", index: i, selected, rowId }, left: 0, right: width };
    lines.push([
      segment(selected ? "▌ " : "  ", selected ? "focus / accent" : "chrome"),
      segment(truncate(text, width - 3), selected ? "focus / accent" : row.kind === "passage" ? "prose · dim" : "prose")
    ]);
  }
  lines.push([segment("  ↑↓ move   enter select   esc close", "chrome")]);
  return { lines: lines.slice(0, height).map(line => fitLine(line, width)), selectable: null };
}
