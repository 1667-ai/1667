import { useEffect, useRef, useState } from "react";
import { useAppContext } from "../app/context.js";
import { Modal } from "../ui/Modal.js";
import type { DirectionSession } from "./directions.js";

function AdvisorWait() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <p className="modal-status" role="status">
      Asking three advisors…{seconds > 0 && <span aria-hidden="true"> {seconds}s</span>}
    </p>
  );
}

export function DirectionDialog({ session }: { readonly session: DirectionSession }) {
  const { actions: { directions } } = useAppContext();
  const cancel = useRef<HTMLButtonElement>(null);
  const selected = session.choices?.filter((choice) => choice.selected) ?? [];
  const count = selected.length;
  return (
    <Modal onCancel={directions.close} ariaLabel="Suggested directions" className="direction-modal">
      <form className="modal-form" onSubmit={(event) => {
        event.preventDefault();
        void directions.submit();
      }}>
        <h2>Suggested directions</h2>
        {session.error ? <p role="alert">{session.error}</p> : session.choices === null ? <AdvisorWait /> : (
          <p className="modal-status" role="status">
            {session.inactive
              ? "Story changed. Copy your edits and ask the advisors again."
              : session.interrupted
              ? "Writing was interrupted. Check the last take before you retry. Only unsent directions are selected."
              : "Select or edit directions. Each selection creates a sibling take."}
          </p>
        )}
        {session.choices?.map(({ advisor, direction, selected }, index) => (
          <div className="direction-choice" key={index}>
            <label>
              <input type="checkbox" checked={selected}
                onChange={(event) => directions.change(index, { selected: event.currentTarget.checked })} />
              {advisor}
            </label>
            <div className="field">
              <textarea rows={2} aria-label={`Direction ${index + 1}`} value={direction}
                onChange={(event) => directions.change(index, { direction: event.currentTarget.value })} />
            </div>
          </div>
        ))}
        <div className="modal-actions">
          <button ref={cancel} type="button" className="btn btn-ghost" onClick={directions.close}>Cancel</button>
          {session.error && (
            <button type="button" className="btn btn-primary" onClick={() => {
              // Keep manuscript shortcuts inactive when the retry button disappears.
              cancel.current?.focus();
              void directions.suggest();
            }}>Try again</button>
          )}
          {session.choices !== null && !session.inactive && (
            <button type="submit" className="btn btn-primary" disabled={!count || selected.some((choice) => !choice.direction.trim())}>
              {count ? `Continue · ${count} ${count === 1 ? "take" : "takes"}` : "Continue"}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
