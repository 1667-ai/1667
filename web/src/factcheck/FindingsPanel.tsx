import { useEffect, useState } from "react";
import type { StoryPayload } from "../../../shared/types.js";
import { dependencyRewrite } from "../../../client/fact-dependencies.js";
import { pushToast } from "../app/toasts.js";
import { useAppContext } from "../app/context.js";
import { useStore } from "../app/store.js";
import { findingRows, runSummary, type FindingRow } from "./model.js";

const STATUS_LABEL = { current: "", "off-line": "Other line", stale: "Out of date" } as const;

/** The panel's Findings view: one row per contradiction the last Fact check
 * found, with the Fact's name, the quote and what contradicts. The keys (↑↓,
 * Enter) are handled by `StoryPanel`, which owns the keyboard. */
export function FindingsPanel(
  { payload, cursor, onCursor }: {
    readonly payload: StoryPayload;
    readonly cursor: number;
    readonly onCursor: (index: number) => void;
  }
) {
  const { store, actions } = useAppContext();
  const findings = useStore(store, (state) => state.factCheck.findings);
  const [selectedRow, setSelectedRow] = useState<HTMLElement | null>(null);
  useEffect(() => { selectedRow?.scrollIntoView({ block: "nearest" }); }, [selectedRow, cursor]);

  if (findings === null || findings.storyId !== payload.id) {
    return <p className="panel-empty">No Fact check yet. Use the palette (:) to check a chapter or the story line.</p>;
  }
  const rows = findingRows(findings.run, payload);
  const dependent = "change" in findings.run;
  async function rewrite(row: FindingRow) {
    if (!row.dependency || row.status !== "current") return;
    const target = await dependencyRewrite(row.dependency.change, row.dependency.part, payload);
    const { story } = store.get();
    if (!target || story.kind !== "loaded" || story.payload !== payload || store.get().factCheck.findings !== findings) {
      return pushToast(store, "This finding is out of date. Check the Fact again.");
    }
    actions.story.focusPart(row.partId);
    await actions.generation.rewrite({ partId: row.partId, ...target });
  }
  return (
    <div className="findings-view">
      {dependent && rows.length > 0 && (
        <div className="dependency-heading">
          <strong>{rows[0]!.factName}</strong>
          <span>These parts may depend on the previous Fact State.</span>
        </div>
      )}
      <p className="findings-summary">
        {dependent ? rows.length + (rows.length === 1 ? " dependent part" : " dependent parts")
          : rows.length === 0 ? "No contradictions found" : `${rows.length} ${rows.length === 1 ? "contradiction" : "contradictions"}`}
        {" · "}{runSummary(findings.run)}
      </p>
      <ol className="panel-list" aria-label="Findings">
        {rows.map((row: FindingRow, index) => {
          const selected = index === cursor;
          return (
            <li
              key={row.key}
              ref={selected ? setSelectedRow : undefined}
              className={`panel-row finding-row${selected ? " selected" : ""}${row.status === "current" ? "" : " dimmed"}`}
              aria-current={selected ? "true" : undefined}
              onClick={() => {
                onCursor(index);
                actions.factCheck.select(row);
              }}
            >
              <div className="panel-row-main">
                {!dependent && <span className="panel-row-title">{row.factName}</span>}
                <q className="finding-quote">{row.quote}</q>
                {!dependent && <span className="finding-statement">{row.statement}</span>}
                <span className="panel-row-meta">
                  {row.partNumber === null ? "Not on this line" : `Part ${row.partNumber}`}
                  {row.status === "current" ? "" : ` · ${STATUS_LABEL[row.status]}`}
                </span>
                {row.dependency && row.status !== "stale" && (
                  <button type="button" className="btn btn-small" onFocus={() => onCursor(index)} onClick={event => {
                    event.stopPropagation();
                    // The line switch can relabel this same button between clicks.
                    if (event.detail > 1) return;
                    onCursor(index);
                    if (row.status === "off-line") actions.factCheck.select(row);
                    else void rewrite(row);
                  }}>
                    {row.status === "off-line" ? "Open story line" : "Rewrite as new take"}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
