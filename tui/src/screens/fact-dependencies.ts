import { dependencyRows } from "../../../client/fact-dependencies.js";
import { dependencyPlanSummary, dependencySummary } from "../../../shared/fact-dependencies.js";
import { factName } from "../../../shared/fact-view.js";
import type { StoryPayload } from "../../../shared/types.js";
import type { DependencyReview } from "../fact-dependencies.js";
import { wrapText } from "../wrap.js";
import { dimPage, panelContentRows, panelHorizontalGeometry, placePanel, raisedSegment } from "./overlay.js";
import { boundedContent, panelRowWindow } from "./panel-table-layout.js";
import { truncate, type DisplayRole, type FrameLine } from "./story/frame.js";

export function renderDependencies(
  base: FrameLine[], review: DependencyReview, payload: StoryPayload, width: number, height: number
) {
  const { contentWidth } = panelHorizontalGeometry(width);
  const content: FrameLine[] = [];
  const add = (text: string, role: DisplayRole = "prose") => {
    for (const line of wrapText(text, [], Math.max(1, contentWidth - 2))) {
      content.push([raisedSegment("  " + line.text, role)]);
    }
  };
  const { plan, change, cursor } = review;
  const report = review.replanning ? undefined : review.report;
  add(truncate(factName(change.fact), contentWidth - 2), "context facts");
  let footer = "esc close";
  if (review.pending) {
    add(plan ? "Checking parts across all story lines…" : "Counting matching parts…");
    footer = "esc cancel";
  } else if (review.error) {
    add(review.error, "context warning");
    footer = review.replanning ? "↵ plan again · esc findings" : "↵ plan again · esc close";
  } else if (report) {
    const rows = dependencyRows({ change, report }, payload);
    const selected = rows[cursor];
    add(dependencySummary(report), "chrome");
    if (selected) {
      const detail = wrapText("“" + selected.part.quote + "”", [], Math.max(1, contentWidth - 2));
      const available = Math.max(1, panelContentRows(height) - content.length);
      const budget = Math.max(1, available - Math.min(Math.floor(available / 2), detail.length + 1));
      const { start, end } = panelRowWindow(rows.map(() => 1), cursor, budget);
      for (let i = start; i < end; i++) {
        const { part, status } = rows[i]!;
        const label = status === "stale" ? " · out of date" : status === "off-line" ? " · other line" : "";
        const text = (i === cursor ? "› " : "  ") + "part " + part.partNumber + label + "  " + part.quote.replace(/\s+/gu, " ");
        content.push([raisedSegment(truncate(text, contentWidth), i === cursor ? "context facts" : "chrome")]);
      }
      content.push([]);
      for (const line of detail.slice(0, Math.max(0, available - (end - start) - 1))) {
        content.push([raisedSegment("  " + line.text, "prose")]);
      }
      footer = selected.status === "current" ? "↑↓ move · ↵ focus · r rewrite as new take · p plan again · esc close"
        : selected.status === "off-line" ? "↑↓ move · ↵ open story line · p plan again · esc close" : "↑↓ move · p plan again · esc close";
    } else {
      add("No dependent parts found.");
      footer = "p plan again · esc close";
    }
  } else if (plan) {
    add(dependencyPlanSummary(plan));
    add("Check for uses of the previous Fact State. The story stays unchanged.", "chrome");
    if (plan.requestCount) footer = "y check · esc cancel";
    else if (review.replanning) footer = "esc findings";
  }
  const title = report ? "dependent parts · " + report.findings.length : "find dependent parts";
  return placePanel(dimPage(base), title, boundedContent(content, contentWidth), footer, width, height, 106);
}
