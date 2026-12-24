import { conceptRows } from "../../shared/concept-rows.js";
import type { ConceptScope } from "../../shared/concept-tags.js";
import { createSearchState, type SearchState } from "../../shared/search-model.js";
import type { AppSource } from "./app.js";
import { abortPendingSearch } from "./search-request.js";
import type { RuntimeState } from "./state.js";

export async function openConceptTags(state: RuntimeState, source: AppSource, focused: string | null, repaint: () => void) {
  const search = createSearchState(source.stories);
  search.concepts = { focused, expanded: null, report: { enabled: false, passages: [] } };
  if (state.search) abortPendingSearch(state.search);
  state.search = search;
  state.mode = "SEARCH";
  const pending = loadConceptTags(state, search, source, "saved", repaint);
  if (state.renderOnce) await pending;
}

export async function loadConceptTags(
  state: RuntimeState, search: SearchState, source: AppSource, scope: ConceptScope, repaint: () => void
) {
  const model = search.concepts;
  if (!model || search.pending) return;
  if (!source.api.storyConcepts) {
    search.error = "Connect to a 1667 server to use concept tags.";
    return;
  }
  const controller = new AbortController();
  search.pending = controller;
  search.error = null;
  const { id, aggregateVersion } = state.payload;
  try {
    const result = await source.api.storyConcepts(id, scope, scope === "part" ? model.focused ?? undefined : undefined,
      controller.signal, aggregateVersion);
    if (search.pending !== controller || state.search !== search) return;
    model.report = result;
    model.expanded = null;
    const rows = conceptRows(result, state.payload, model.focused, search.query, null);
    search.cursor = Math.max(0, rows.findIndex(row => row.kind === "tag"));
  } catch (reason) {
    if (!controller.signal.aborted) search.error = reason instanceof Error ? reason.message : "Could not load concept tags.";
  } finally {
    if (search.pending === controller) {
      search.pending = null;
      repaint();
    }
  }
}
