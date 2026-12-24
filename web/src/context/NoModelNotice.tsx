import { isDemoPage } from "../app/connection.js";
import { useAppContext } from "../app/context.js";
import { openSettings } from "../app/router.js";
import { useStore } from "../app/store.js";
import { phaseText, useLocalModel } from "../local-model/local-model.js";
import { showSectionFirst } from "../settings/first-section.js";

/** Tells a new writer why the text does not fit the story. The demo shows how
 * a model writes, so it has no such line. */
export function NoModelNotice() {
  const { store } = useAppContext();
  // A backend with no model names itself "dry-run" (`deriveGenerationRuntime`).
  const noModel = useStore(store, (state) => state.context.runtime?.runtime.model === "dry-run");
  const { status } = useLocalModel();
  if (!noModel || isDemoPage()) return null;
  const progress = status === null ? null : phaseText(status);
  return (
    <p className="composer-no-model">
      <span role="status">{progress === null ? "No model is connected, so 1667 writes sample text." : `${progress} Until then, 1667 writes sample text.`}</span>
      <button
        type="button"
        className="btn btn-ghost btn-small"
        title="Open the Connection settings"
        onClick={() => { showSectionFirst("Connection"); openSettings(); }}
      >
        {progress === null ? "Connect a model" : "Show"}
      </button>
    </p>
  );
}
