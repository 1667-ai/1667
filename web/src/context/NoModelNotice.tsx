import { useEffect } from "react";
import { isDemoPage } from "../app/connection.js";
import { useAppContext } from "../app/context.js";
import { openSettings } from "../app/router.js";
import { useStore } from "../app/store.js";
import { isGenerationActive } from "../generation/state.js";
import { isDownloaded, phaseText, useLocalModel } from "../local-model/local-model.js";
import { showSectionFirst } from "../settings/first-section.js";

/** Tells the writer why the text does not fit the story, or why there is none:
 * no model is connected, or the model on this computer is off. The demo shows
 * how a model writes, so it has no such line. */
export function NoModelNotice() {
  const { store } = useAppContext();
  const runtime = useStore(store, (state) => state.context.runtime);
  const writing = useStore(store, (state) => isGenerationActive(state.generation));
  const { status, send } = useLocalModel();
  // A model that stopped by itself shows here after the request that failed.
  useEffect(() => { if (!writing) send(); }, [writing, send]);
  if (runtime === null || isDemoPage()) return null;
  const progress = status === null ? null : phaseText(status);
  const show = (label: string) => (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      title="Open the Connection settings"
      onClick={() => { showSectionFirst("Connection"); openSettings(); }}
    >
      {label}
    </button>
  );
  // A backend with no model names itself "dry-run" (`deriveGenerationRuntime`).
  if (runtime.runtime.model === "dry-run") {
    return (
      <p className="composer-no-model">
        <span role="status">{progress === null ? "No model is connected, so 1667 writes sample text." : `${progress} Until then, 1667 writes sample text.`}</span>
        {show(progress === null ? "Connect a model" : "Show")}
      </p>
    );
  }
  if (status === null || status.running !== null) return null;
  const own = status.choices.find((choice) => runtime.route.endsWith(`\0${status.baseUrl}\0${choice.id}`));
  if (own === undefined) return null;
  return (
    <p className="composer-no-model">
      <span role="status">{progress ?? `${own.name} is off, so 1667 cannot write with it.`}</span>
      {progress !== null
        ? show("Show")
        : isDownloaded(own)
          ? <button type="button" className="btn btn-ghost btn-small" onClick={() => send({ action: "use", modelId: own.id })}>Start</button>
          : show("Connect a model")}
    </p>
  );
}
