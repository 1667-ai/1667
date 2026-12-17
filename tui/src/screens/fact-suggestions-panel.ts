import { proposalTarget } from "../../../client/fact-state-review.js";
import type { StoryPayload } from "../../../shared/types.js";
import type { FactSuggestions } from "../fact-suggestions.js";
import type { HitRows } from "../hit.js";
import type { KeyAction } from "../keys.js";
import { wrapText } from "../wrap.js";
import { dimPage, panelContentRows, panelHorizontalGeometry, placePanel, raisedSegment } from "./overlay.js";
import { boundedContent } from "./panel-table-layout.js";
import { truncate, visibleWidth, type DisplayRole, type FrameComposition, type FrameLine } from "./story/frame.js";

export function factSuggestionPages(
  review: FactSuggestions, payload: StoryPayload, width: number, height: number
) {
  const { contentWidth } = panelHorizontalGeometry(width);
  const content: FrameLine[] = [];
  const add = (text: string, role: DisplayRole = "prose") => {
    for (const line of wrapText(text, [], Math.max(1, contentWidth - 2))) {
      content.push([raisedSegment("  " + line.text, role)]);
    }
  };
  const change = review.changes[review.cursor];
  const target = change ? proposalTarget(payload, change) : null;
  add("This story · up to one utility request per model take.", "chrome");
  if (review.checking) add("Reading the new take…", "chrome");
  if (review.failure) add(review.failure, "context warning");
  if (change) {
    content.push([]);
    const location = target ? "part " + target.partNumber : "out of date";
    const tag = change.sourceTag ? ` [${change.sourceTag}]` : "";
    add(`${review.cursor + 1}/${review.changes.length} · ${change.name}${tag} · ${location}`, target ? "context facts" : "context warning");
    add("“" + change.quote + "”");
    content.push([]);
    add(target ? "Current" : "At generation", "chrome");
    add(change.currentText);
    content.push([]);
    add("Proposed", "chrome");
    add(change.text);
  } else if (!review.checking && !review.failure) {
    content.push([]);
    add("No suggestions to review.", "chrome");
  }
  const rows = Math.max(1, panelContentRows(height));
  const count = Math.ceil(content.length / rows);
  const page = Math.min(review.page, count - 1);
  return { page, count, lines: content.slice(page * rows, (page + 1) * rows), target };
}

export function renderFactSuggestionsPanel(
  base: FrameLine[], review: FactSuggestions, payload: StoryPayload, width: number, height: number, rows: HitRows
): FrameComposition {
  const { contentWidth, footerWidth, titleWidth } = panelHorizontalGeometry(width);
  const { page, count, lines, target } = factSuggestionPages(review, payload, width, height);
  const controls: { token: string; action: KeyAction; rowId?: string }[] = [];
  const change = review.changes[review.cursor];
  if (change) {
    const rowId = JSON.stringify([change.partId, change.genId, change.factId]);
    if (target) controls.push({ token: "a accept", action: "accept-suggestion", rowId });
    controls.push({ token: "r reject", action: "reject-suggestion", rowId });
  }
  if (review.enabled !== null) controls.push({ token: "s toggle", action: "toggle-suggestions" });
  if (count > 1) controls.push({ token: "PgUp", action: "scroll-up" }, { token: "PgDn", action: "scroll-down" });
  if (review.changes.length > 1) controls.push({ token: "↑ prev", action: "focus-previous" }, { token: "↓ next", action: "focus-next" });
  controls.push({ token: "esc close", action: "cancel" });
  const full = controls.map(({ token }) => token).join(" · ");
  const compact = visibleWidth(full) > footerWidth;
  const actions = compact ? controls.map((control) => control.rowId && footerWidth >= 17 ? control
    : { ...control, token: control.token.split(" ")[0]! }) : controls;
  const footer = truncate(compact ? actions.map(({ token }) => token).join(" ") : full, footerWidth);
  const setting = review.enabled === null ? "unavailable" : review.enabled ? "on" : "off";
  const fullTitle = "Fact State suggestions " + setting + (count > 1 ? ` · page ${page + 1}/${count}` : "");
  const pages = count > 1 ? ` ${page + 1}/${count}` : "";
  const compactTitle = "Suggestions " + setting + pages;
  const title = visibleWidth(fullTitle) <= titleWidth ? fullTitle
    : visibleWidth(compactTitle) <= titleWidth ? compactTitle
    : (review.enabled === null ? "n/a" : "s " + setting) + pages;
  return placePanel(dimPage(base), title, boundedContent(lines, contentWidth), footer, width, height, 106, {
    rows, footerActions: actions.filter(({ token }) => footer.includes(token))
  });
}
