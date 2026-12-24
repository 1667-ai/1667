import type { StoryPayload } from "./types.js";
import type { SearchHit } from "./story-search.js";
import type { ConceptPassage, ConceptReport, ConceptScope } from "./concept-tags.js";

export type ConceptRow =
  | { kind: "analyze"; label: string; scope: Exclude<ConceptScope, "saved"> }
  | { kind: "tag"; label: string; count: number }
  | { kind: "passage"; label: string; hit: SearchHit };

export function conceptRows(
  report: ConceptReport, story: StoryPayload, focused: string | null, query: string, expanded: string | null
): ConceptRow[] {
  const parts = new Map(story.path.map((part, i) => [part.id, i + 1]));
  const rows: ConceptRow[] = [];
  if (report.enabled && !query) {
    const selected = focused && story.nodes.find(node => node.id === focused);
    if (selected && selected.role !== "summary" && selected.words > 0) {
      const depth = parts.get(selected.id);
      rows.push({ kind: "analyze", label: depth ? "Analyze part " + depth : "Analyze selected take", scope: "part" });
    }
    rows.push({ kind: "analyze", label: "Analyze current line", scope: "line" },
      { kind: "analyze", label: "Analyze all takes", scope: "story" });
  }
  const groups = new Map<string, ConceptPassage[]>();
  const filter = query.trim().toLowerCase();
  for (const passage of report.passages) {
    for (const label of passage.labels) {
      if (!label.toLowerCase().includes(filter)) continue;
      const group = groups.get(label) ?? [];
      group.push(passage);
      groups.set(label, group);
    }
  }
  const sorted = [...groups].sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b));
  for (const [label, group] of sorted) {
    rows.push({ kind: "tag", label, count: group.length });
    if (expanded !== label) continue;
    for (const { partId, excerpt } of group) {
      const depth = parts.get(partId);
      rows.push({
        kind: "passage", label: (depth ? "Part " + depth : "Other line") + " · " + excerpt,
        hit: {
          storyId: story.id, storyTitle: story.title, kind: "prose", targetId: partId, depth: depth ?? 0,
          snippet: excerpt, snippetMatch: 0, matchLength: 0, context: excerpt, contextMatch: 0
        }
      });
    }
  }
  return rows;
}
