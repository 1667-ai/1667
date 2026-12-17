import { useAppContext } from "../app/context.js";
import { Modal } from "../ui/Modal.js";
import type { DirectionSession } from "./directions.js";

export function DirectionDialog({ session }: { readonly session: DirectionSession }) {
  const { actions: { directions } } = useAppContext();
  const selected = session.choices?.filter((choice) => choice.selected) ?? [];
  const count = selected.length;
  return (
    <Modal onCancel={directions.close} ariaLabel="Suggested directions" className="direction-modal">
      <form className="modal-form" onSubmit={(event) => {
        event.preventDefault();
        void directions.submit();
      }}>
        <h2>Suggested directions</h2>
        <p className="modal-status" role="status">
          {session.choices === null ? "Asking three advisors…" : session.inactive
            ? "Story changed. Copy your edits and ask the advisors again."
            : session.interrupted
            ? "Writing was interrupted. Check the last take before you retry. Only unsent directions are selected."
            : "Select or edit directions. Each selection creates a sibling take."}
        </p>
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
          <button type="button" className="btn btn-ghost" onClick={directions.close}>Cancel</button>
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
