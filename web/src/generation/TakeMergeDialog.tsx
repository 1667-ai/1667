import {
  MERGE_DESCRIPTION, siblingTakes, SYNTHESIS_DESCRIPTION, SYNTHESIS_HINT, takeLabel
} from "../../../shared/take-merge.js";
import { useAppContext } from "../app/context.js";
import { Modal } from "../ui/Modal.js";
import type { TakeMergeSession } from "./take-merge.js";

export function TakeMergeDialog({ session }: { readonly session: TakeMergeSession }) {
  const { actions: { takeMerge } } = useAppContext();
  if (session.stale) {
    return (
      <Modal onCancel={takeMerge.close} ariaLabel="Merge takes" className="take-merge">
        <h2>Merge takes</h2>
        <p role="alert">{session.pendingGenId || session.instruction ? session.error : "Story changed. Select the takes again."}</p>
        {session.instruction && <label className="field">Merge instruction
          <textarea rows={3} readOnly value={session.instruction} />
        </label>}
        <div className="modal-actions"><button type="button" className="btn" onClick={takeMerge.close}>Close</button></div>
      </Modal>
    );
  }
  const takes = siblingTakes(session.payload, session.focusedId);
  const { mode, comparison, pending, instruction } = session;
  const locked = !!pending || !!session.pendingGenId;
  const writing = mode === "merge";
  return (
    <Modal onCancel={takeMerge.close} ariaLabel="Merge takes" className="take-merge">
      <h2>Merge takes</h2>
      <p className="modal-status">Create a new sibling take. Both originals stay on their lines.</p>
      <div className="merge-pair">
        {(["takeA", "takeB"] as const).map((side) => (
          <label key={side} className="field">
            <span>Take {side === "takeA" ? "A" : "B"}</span>
            <select value={session[side]} disabled={locked}
              onChange={(event) => takeMerge.select(side, event.currentTarget.value)}>
              {takes.map((take) => <option key={take.id} value={take.id}>{takeLabel(take)}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className="merge-compare">
        <button type="button" className="btn btn-ghost" disabled={locked} onClick={() => void takeMerge.run("compare")}>
          {pending === "compare" ? "Comparing…" : "Compare"}
        </button>
        <span className="modal-status">Ask the utility model about events, tone and Facts.</span>
      </div>
      {session.error && <p role="alert">{session.error}</p>}
      {comparison && <dl className="merge-result" aria-live="polite">
        <dt>Events</dt><dd>{comparison.events}</dd>
        <dt>Tone</dt><dd>{comparison.tone}</dd>
        <dt>Facts</dt><dd>{comparison.facts}</dd>
      </dl>}
      <div className="merge-mode" role="radiogroup" aria-label="Writing mode">
        {(["merge", "synthesize"] as const).map((choice) => (
          <label key={choice}>
            <input type="radio" name="mode" checked={mode === choice} onChange={() => takeMerge.change({ mode: choice })}
              aria-labelledby={choice + "-label"} aria-describedby={choice + "-description"} />
            <span id={choice + "-label"}>{choice === "merge" ? "Merge" : "Synthesize"}</span>
            <span id={choice + "-description"} className="modal-status">
              {choice === "merge" ? MERGE_DESCRIPTION : SYNTHESIS_DESCRIPTION}
            </span>
          </label>
        ))}
      </div>
      {writing
        ? <label className="field">What should the new take keep?
          <textarea rows={3} value={instruction} readOnly={!!session.pendingGenId} placeholder="Keep the dialogue from A and the ending from B."
            onChange={(event) => takeMerge.change({ instruction: event.currentTarget.value })} />
        </label>
        : <p className="modal-status">{SYNTHESIS_HINT}</p>}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={takeMerge.close}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={locked || (writing && !instruction.trim())}
          onClick={() => void takeMerge.run("write")}>{writing ? "Merge" : "Synthesize"}</button>
      </div>
    </Modal>
  );
}
