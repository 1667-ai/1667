import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiErrorCode } from "../../../client/api-error.js";
import { conceptRows } from "../../../shared/concept-rows.js";
import type { ConceptReport, ConceptScope } from "../../../shared/concept-tags.js";
import { useAppContext } from "../app/context.js";
import { useStore } from "../app/store.js";
import { pushToast } from "../app/toasts.js";
import { effectiveFocusedPartId } from "../story/state.js";
import { Modal } from "../ui/Modal.js";
import { searchAvailable } from "./available.js";
import { openSearchHit } from "./open-hit.js";

const PAGE_SIZE = 100;

export function ConceptDialog({ onClose }: { readonly onClose: () => void }) {
  const { store, actions } = useAppContext();
  const story = useStore(store, state => state.story);
  const payload = story.kind === "loaded" ? story.payload : null;
  const focused = story.kind === "loaded" ? effectiveFocusedPartId(story) : null;
  const [alternative, setAlternative] = useState("");
  const alternatives = useMemo(() => {
    if (!payload) return [];
    const path = new Set(payload.path.map(part => part.id));
    return payload.nodes.filter(node => !path.has(node.id) && node.role !== "summary" && node.words > 0);
  }, [payload]);
  const selected = alternative || focused;
  const [report, setReport] = useState<ConceptReport | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pending, setPending] = useState<ConceptScope | null>(null);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);

  const run = useCallback(async (scope: ConceptScope, partId?: string) => {
    const state = store.get();
    const { connection } = state;
    if (state.overlay !== "concepts" || !payload || !searchAvailable(state)
      || state.story.kind !== "loaded" || state.story.payload !== payload) return;
    if (connection.kind !== "connected" || !connection.api.storyConcepts) {
      setError("Connect to a 1667 server to use concept tags.");
      return;
    }
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setError("");
    setPending(scope);
    try {
      const result = await connection.api.storyConcepts(payload.id, scope, partId, controller.signal, payload.aggregateVersion);
      if (!controller.signal.aborted) {
        setReport(result);
        setExpanded(null);
        setPage(0);
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (apiErrorCode(reason) === "revision_conflict") {
        setReport(null);
        onClose();
        await actions.story.load(payload.id);
        pushToast(store, "The story changed. Review the story before you analyze it again.");
        return;
      }
      setError(reason instanceof Error ? reason.message : "Could not load concept tags.");
    } finally {
      if (request.current === controller) setPending(null);
    }
  }, [store, payload, actions, onClose]);

  useEffect(() => {
    setReport(null);
    setAlternative("");
    void run("saved");
    return () => request.current?.abort();
  }, [run]);

  const { commands, results, count } = useMemo(() => {
    const rows = report && payload ? conceptRows(report, payload, selected, query, expanded) : [];
    return {
      commands: rows.filter(row => row.kind === "analyze"),
      results: rows.filter(row => row.kind !== "analyze"),
      count: rows.filter(row => row.kind === "tag").length
    };
  }, [report, payload, selected, query, expanded]);
  const pages = Math.ceil(results.length / PAGE_SIZE);
  const start = page * PAGE_SIZE;
  function toggle(label: string, index: number) {
    // Keep the selected label visible when the previous group collapses.
    const position = results.slice(0, index).filter(row => row.kind === "tag").length;
    setPage(Math.floor(position / PAGE_SIZE));
    setExpanded(expanded === label ? null : label);
  }
  const status = pending === "saved" ? "Loading saved tags…"
    : pending ? "Analyzing prose… Close to cancel."
    : error || (count ? count + (count === 1 ? " concept" : " concepts") + " · Select a tag to see passages."
      : query ? "No matching concepts." : "No saved concept tags.");
  return (
    <Modal onCancel={onClose} ariaLabel="Concept tags" className="search-modal concept-modal">
      <div className="search-bar">
        <strong>Concept tags</strong>
        <div className="search-field">
          <input className="search-input" autoFocus aria-label="Filter concept tags" placeholder="Filter tags…"
            value={query} onChange={event => { setQuery(event.target.value); setPage(0); setExpanded(null); }} />
        </div>
        <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
      </div>
      {report?.enabled && !query && (
        <div className="search-bar">
          {alternatives.length > 0 && (
            <select className="btn btn-small concept-take" aria-label="Take to analyze" value={alternative}
              disabled={pending !== null} onChange={event => setAlternative(event.target.value)}>
              <option value="">Current part</option>
              {alternatives.map((node, i) => (
                <option key={node.id} value={node.id}>Other take {i + 1} · {node.preview}</option>
              ))}
            </select>
          )}
          {commands.map(row => (
            <button type="button" key={row.scope} className="btn btn-small" disabled={pending !== null}
              onClick={() => void run(row.scope, row.scope === "part" ? selected ?? undefined : undefined)}>
              {row.label}
            </button>
          ))}
        </div>
      )}
      <p className="search-status" role="status">{status}</p>
      {report && !report.enabled && (
        <p className="search-status">To analyze prose, enable concept tags in Settings → Advanced.</p>
      )}
      {count > 0 && (
        <div className="search-list" key={page}>
          {results.slice(start, start + PAGE_SIZE).map((row, i) => row.kind === "tag" ? (
            <button type="button" className="menu-item" key={"tag:" + row.label} aria-expanded={expanded === row.label}
              onClick={() => toggle(row.label, start + i)}>
              <span aria-hidden="true">{expanded === row.label ? "▾" : "▸"}</span>
              <span className="search-group-name" title={row.label}>{row.label}</span>
              <span className="search-count">{row.count} {row.count === 1 ? "passage" : "passages"}</span>
            </button>
          ) : (
            <button type="button" className="menu-item concept-passage" key={i}
              onClick={() => void openSearchHit(row.hit, store, actions, onClose)}>{row.label}</button>
          ))}
        </div>
      )}
      {pages > 1 && (
        <div className="search-bar">
          <button type="button" className="btn btn-small" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="search-count">Page {page + 1} of {pages}</span>
          <button type="button" className="btn btn-small" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}
    </Modal>
  );
}
