import { useEffect, useState } from "react";
import type { StoryPayload } from "../../../shared/types.js";
import { useAppContext } from "../app/context.js";
import { useStore } from "../app/store.js";
import { errorMessage, pushToast } from "../app/toasts.js";
import { proposalTarget } from "../../../client/fact-state-review.js";

export function FactStateProposals({ payload }: { readonly payload: StoryPayload }) {
  const { store, actions } = useAppContext();
  const preference = useStore(store, ({ connection }) =>
    connection.kind === "connected" ? connection.factProposalPreference : undefined);
  const proposals = useStore(store, (state) => state.facts.proposals);
  const checking = useStore(store, (state) => state.facts.checking.some((item) => item.storyId === payload.id));
  const busy = useStore(store, (state) => state.facts.busy);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const changes = proposals.filter((item) => item.storyId === payload.id);

  useEffect(() => {
    if (!preference) return;
    let active = true;
    void preference(payload.id).then(
      (value) => { if (active) setEnabled(value); },
      (error) => { if (active) pushToast(store, errorMessage(error)); }
    );
    return () => { active = false; };
  }, [payload.id, preference, store]);

  async function toggle() {
    if (!preference || enabled === null || saving) return;
    setSaving(true);
    try {
      setEnabled(await preference(payload.id, !enabled));
    } catch (error) {
      pushToast(store, errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="fact-proposals" aria-label="Fact State proposals">
      <button
        type="button" className="switch" role="switch" aria-checked={enabled === true}
        disabled={!preference || enabled === null} aria-busy={saving} onClick={() => void toggle()}
        aria-describedby="proposal-cost"
      >
        Suggest Fact State changes
        <span aria-hidden="true">{enabled === null ? "…" : enabled ? "On" : "Off"}</span>
      </button>
      <p className="facts-note" id="proposal-cost">Up to one utility request per model take in this story.</p>
      {checking && <p className="facts-note" role="status">Reading the new take…</p>}
      {changes.length > 0 && (
        <ol className="panel-list" aria-label="Proposed changes">
          {changes.map((change) => {
            const target = proposalTarget(payload, change);
            return (
              <li key={JSON.stringify([change.genId ?? change.partId, change.factId])} className="fact-proposal">
                <div className="facts-summary">
                  <strong>{change.name}</strong>
                  {change.sourceTag && <span className="label-chip">{change.sourceTag}</span>}
                  {target !== null
                    ? <button type="button" className="btn btn-ghost btn-small" title="Go to the quoted take"
                        onClick={() => actions.story.focusPart(change.partId)}>Part {target.partNumber}</button>
                    : <span className="panel-row-state stale">Out of date</span>}
                </div>
                <q className="finding-quote">{change.quote}</q>
                <dl>
                  <dt className="facts-label">{target ? "Current" : "At generation"}</dt>
                  <dd>{change.currentText}</dd>
                  <dt className="facts-label">Proposed</dt>
                  <dd>{change.text}</dd>
                </dl>
                <div className="facts-editor-actions">
                  <button type="button" className="btn btn-small btn-ghost" disabled={busy}
                    onClick={() => actions.facts.reject(change)}>Reject</button>
                  <button type="button" className="btn btn-small btn-primary" disabled={busy || !target}
                    onClick={() => void actions.facts.accept(change)}>Accept</button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
