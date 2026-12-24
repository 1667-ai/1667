import { useAppContext } from "./context.js";
import { useStore } from "./store.js";
import { NoteDialog } from "../notes/NoteDialog.js";
import { lazyView } from "../ui/LazyView.js";

// The note dialog takes text immediately. The direction dialog can load while
// the model prepares suggestions.
const TakeMergeDialog = lazyView(() => import("../generation/TakeMergeDialog.js"), "TakeMergeDialog", { floating: true, asked: true });
const DirectionDialog = lazyView(() => import("../generation/DirectionDialog.js"), "DirectionDialog", { floating: true, asked: true });
const FactCheckDialog = lazyView(() => import("../factcheck/FactCheckDialog.js"), "FactCheckDialog", { floating: true, asked: true });
const ImportReportDialog = lazyView(() => import("../imports/ImportReportDialog.js"), "ImportReportDialog", { floating: true, asked: true });

/** The dialogs of the notes, the Fact check and the imports. */
export function LazyDialogs() {
  const { store, actions } = useAppContext();
  const noteOpen = useStore(store, (state) => state.notes.open !== null);
  const merge = useStore(store, (state) =>
    state.connection.kind === "connected" && state.route.kind === "story" && state.takeMerge?.payload.id === state.route.id
    && state.generation.kind === "idle" && state.takeMerge.pending !== "write" ? state.takeMerge : null);
  const directions = useStore(store, (state) =>
    state.connection.kind === "connected" && state.generation.kind === "idle" ? state.directions : null);
  const factCheckOpen = useStore(store, (state) => state.factCheck.confirm !== null);
  const importReport = useStore(store, (state) => state.imports.report !== null);
  return (
    <>
      {noteOpen && <NoteDialog />}
      {merge && <TakeMergeDialog session={merge} onDismiss={actions.takeMerge.close} />}
      {directions && <DirectionDialog session={directions} onDismiss={actions.directions.close} />}
      {factCheckOpen && <FactCheckDialog onDismiss={actions.factCheck.cancel} />}
      {importReport && <ImportReportDialog onDismiss={actions.imports.closeReport} />}
    </>
  );
}
