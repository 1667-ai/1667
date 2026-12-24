import { apiErrorCode } from "../../../client/api-error.js";
import { useEffect, useRef, useState } from "react";
import {
  changeCurrent, dependencyPlanSummary, dependencyRequest, type FactDependencyReport
} from "../../../shared/fact-dependencies.js";
import { factName } from "../../../shared/fact-view.js";
import type { StoryPayload } from "../../../shared/types.js";
import { useAppContext } from "../app/context.js";
import { runBusyToast } from "../app/run-lock.js";
import { useStore } from "../app/store.js";
import { errorMessage, pushToast } from "../app/toasts.js";
import { Modal } from "../ui/Modal.js";

export function DependencyCheck({ payload }: { payload: StoryPayload }) {
  const { store, actions } = useAppContext();
  const change = useStore(store, state => state.factCheck.change);
  const supported = useStore(store, state =>
    state.connection.kind === "connected" && !!state.connection.api.factDependencies);
  const [planning, setPlanning] = useState(false);
  const [plan, setPlan] = useState<FactDependencyReport | null>(null);
  const pending = useRef<AbortController | null>(null);
  const check = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    setPlanning(false);
    setPlan(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [change, payload.id]);
  useEffect(() => { if (plan?.requestCount) check.current?.focus(); }, [plan]);
  if (!change || !supported || !changeCurrent(change, payload)) return null;

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setPlanning(false);
    setPlan(null);
  }

  async function run(confirmed?: FactDependencyReport) {
    const state = store.get();
    const { connection } = state;
    if (pending.current || !change || connection.kind !== "connected" || !connection.api.factDependencies) return;
    const busy = runBusyToast(state, payload.id);
    if (busy) return pushToast(store, busy);
    const controller = new AbortController();
    pending.current = controller;
    // Keep manuscript shortcuts inactive when Check becomes disabled.
    if (confirmed) status.current?.focus();
    setPlanning(true);
    try {
      const result = await connection.api.factDependencies(
        dependencyRequest(change, payload, confirmed?.planToken), controller.signal
      );
      if (controller.signal.aborted || store.get().connection !== connection || store.get().factCheck.change !== change) return;
      if (!confirmed) {
        setPlan(result);
        return;
      }
      store.set(current => ({
        ...current,
        factCheck: { ...current.factCheck, findings: { storyId: payload.id, run: { change, report: result } } }
      }));
      actions.panel.open("findings");
    } catch (error) {
      if (!controller.signal.aborted) {
        if (apiErrorCode(error) === "revision_conflict") {
          const fresh = await connection.api.loadStory(payload.id).catch(() => null);
          if (controller.signal.aborted || store.get().connection !== connection) return;
          if (fresh) actions.story.adoptPayload(payload.id, fresh);
        }
        cancel();
        pushToast(store, errorMessage(error));
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setPlanning(false);
      }
    }
  }

  return (
    <>
      <button type="button" className="btn btn-small" onClick={() => void run()}>
        Find dependent parts
      </button>
      {(planning || plan) && (
        <Modal ariaLabel="Find dependent parts" onCancel={cancel}>
          <div className="modal-form">
            <h2>Find dependent parts</h2>
            <p className="modal-status">{factName(change.fact)}</p>
            <p className="modal-status" role="status" ref={status} tabIndex={-1}>
              {!plan ? "Counting matching parts…" : planning ? "Checking parts across all story lines…"
                : dependencyPlanSummary(plan)}
            </p>
            <p className="modal-status">The model checks for uses of the previous Fact State. The story stays unchanged.</p>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={cancel}>Cancel</button>
              <button type="button" ref={check} className="btn btn-primary" disabled={planning || !plan?.requestCount}
                onClick={() => plan && void run(plan)}>Check</button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
