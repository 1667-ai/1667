import { useAppContext } from "../app/context.js";
import { useStore } from "../app/store.js";
import { useBarClearance } from "../ui/bar-clearance.js";
import { chapterWord } from "../../../shared/chapter-labels.js";
import type { SummaryRun } from "../chapters/state.js";
import type { FactCheckRunning } from "../factcheck/state.js";
import { manuscriptGenerationView, type GenerationState } from "./state.js";

/**
 * The buttons that go with the generation state (#409 steps 5 and 6):
 * Continue while idle, Stop while it writes, a disabled "Saving…" while the
 * stopped text is committed, and Copy / Retry / Discard for unsaved text.
 * They know nothing of the composer; `onContinue` is the caller's send (the
 * story's composer sends its box, so an empty box is a plain Continue).
 *
 * Look ported from StoryTavern's `ComposerFooter` (`btn-primary btn-cta`,
 * `btn-danger btn-cta`) — see `styles/generation.css`.
 */
export function GenerationButtons({ onContinue }: { readonly onContinue: () => void }) {
  const { store, actions } = useAppContext();
  const kind = useStore(store, (state) => state.generation.kind);
  const runPhase = useStore(store, (state) => (state.chapters.summaryRun ?? state.factCheck.running)?.phase ?? null);

  // A chapter summary and a Fact check have the same Stop, and nothing else
  // (`Esc` stops them too).
  if (kind === "idle" && runPhase !== null) {
    return runPhase === "stopping"
      ? <button type="button" className="btn btn-primary btn-cta" title="Stopping" disabled>Stopping…</button>
      : (
        <button
          type="button"
          className="btn btn-danger btn-cta"
          aria-keyshortcuts="Escape"
          title="Stop (Esc)"
          onClick={() => { if (!actions.chapters.stopSummary()) actions.factCheck.stop(); }}
        >
          Stop
        </button>
      );
  }
  if (kind === "idle") {
    return (
      <button
        type="button"
        className="btn btn-primary btn-cta"
        aria-keyshortcuts="Space"
        title="Continue (Space)"
        onClick={onContinue}
      >
        Continue
      </button>
    );
  }
  if (kind === "unsaved") {
    return (
      <>
        <button
          type="button"
          className="btn btn-danger-quiet"
          title="Discard"
          onClick={actions.generation.discardUnsaved}
        >
          Discard
        </button>
        <button
          type="button"
          className="btn"
          title="Copy text"
          onClick={() => { void actions.generation.copyUnsaved(); }}
        >
          Copy
        </button>
        <button
          type="button"
          className="btn btn-primary"
          title="Save again"
          onClick={() => { void actions.generation.retrySave(); }}
        >
          Retry
        </button>
      </>
    );
  }
  if (kind === "settling") {
    return <button type="button" className="btn btn-primary btn-cta" title="Saving" disabled>Saving…</button>;
  }
  return (
    <button
      type="button"
      className="btn btn-danger btn-cta"
      aria-keyshortcuts="Escape"
      title="Stop (Esc)"
      onClick={actions.generation.stop}
    >
      Stop
    </button>
  );
}

/** The story mount's status text: `null` while idle. The "in this story" case
 * reuses `manuscriptGenerationView`'s own `statusLabel` verbatim (review fix
 * #10) — the exact same Waiting/Thinking/Writing/Not-saved text `StoryView`'s
 * live region shows — so the bar and the manuscript can never disagree. The
 * "a different story" case has no matching `storyId` to view, so it repeats
 * only the one boundary that still applies there: "Waiting…" until either
 * reasoning or text exists (review fix #12). */
export function generationStatusText(
  generation: GenerationState,
  viewingStoryId: string | null,
  summaryRun: SummaryRun | null,
  factCheck: FactCheckRunning | null
): string | null {
  if (generation.kind === "idle") {
    if (summaryRun !== null) return summaryStatusText(summaryRun, viewingStoryId);
    return factCheck === null ? null : factCheckStatusText(factCheck, viewingStoryId);
  }
  if (generation.storyId !== viewingStoryId) {
    if (generation.kind === "unsaved") return `Not saved in ${generation.storyTitle}`;
    return generation.reasoning === null && generation.text.length === 0
      ? `Waiting to write in ${generation.storyTitle}…`
      : `Writing in ${generation.storyTitle}…`;
  }
  return manuscriptGenerationView(generation, generation.storyId)?.statusLabel ?? "";
}

/** The bar's text while a chapter summary runs. */
function summaryStatusText(run: SummaryRun, viewingStoryId: string | null): string {
  if (run.phase === "stopping") return "Stopping…";
  if (run.chapterNumber === null) {
    return run.storyId === viewingStoryId ? "Summarizing the story…" : `Summarizing in ${run.storyTitle}…`;
  }
  return run.storyId === viewingStoryId
    ? `Summarizing Chapter ${chapterWord(run.chapterNumber)}…`
    : `Summarizing in ${run.storyTitle}…`;
}

/** The bar's text while a Fact check runs. */
function factCheckStatusText(run: FactCheckRunning, viewingStoryId: string | null): string {
  if (run.phase === "stopping") return "Stopping…";
  const what = run.storyId === viewingStoryId ? "Checking Facts…" : `Checking Facts in ${run.storyTitle}…`;
  return `${what} ${run.finished} of ${run.total} ${run.total === 1 ? "request" : "requests"}`;
}

/**
 * The Library's bar (`App.tsx`'s `Shell`): shown only while a generation
 * exists somewhere, so "one web generation at a time" always has a visible
 * Stop from wherever the reader is (owner decision 2). It has no composer and
 * no Continue — there is no focused part to continue from on that route.
 */
export function GenerationBar() {
  const { store } = useAppContext();
  const generation = useStore(store, (state) => state.generation);
  const summaryRun = useStore(store, (state) => state.chapters.summaryRun);
  const factCheck = useStore(store, (state) => state.factCheck.running);
  const barRef = useBarClearance();
  if (generation.kind === "idle" && summaryRun === null && factCheck === null) return null;
  return (
    <div ref={barRef} className={`generation-bar${generation.kind === "unsaved" ? " generation-bar-unsaved" : ""}`}>
      <span className="generation-status">{generationStatusText(generation, null, summaryRun, factCheck)}</span>
      <div className="generation-bar-actions">
        <GenerationButtons onContinue={() => {}} />
      </div>
    </div>
  );
}
