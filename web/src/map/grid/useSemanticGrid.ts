import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MIN_GRID_PARTS, type SemanticGridInput, type SemanticGridLayout } from "../../../../shared/semantic-grid.js";
import type { StoryPayload } from "../../../../shared/types.js";
import { buildGridInput } from "./grid-input.js";

export type SemanticGridState =
  | { readonly kind: "small"; readonly parts: number }
  | { readonly kind: "working"; readonly previous: SemanticGridLayout | null; readonly parts: number }
  | { readonly kind: "ready"; readonly layout: SemanticGridLayout }
  | { readonly kind: "failed"; readonly retry: () => void };

interface MadeLayout {
  readonly storyId: string;
  readonly signature: string;
  readonly layout: SemanticGridLayout;
}

/** The last layout of the last story, for this tab only: reopening the map is
 * instant, and a new take starts from it. Nothing is stored on disk. */
let remembered: MadeLayout | null = null;

/** Makes one layout in a worker; `null` when it failed. Returns the stop. */
function makeLayout(input: SemanticGridInput, done: (layout: SemanticGridLayout | null) => void): () => void {
  const worker = new Worker(new URL("./grid-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<SemanticGridLayout>) => done(event.data);
  worker.onerror = () => done(null);
  worker.postMessage(input);
  return () => {
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
  };
}

/**
 * The semantic grid of one story (`GridView` is keyed by the story). The work
 * starts only when a part's id or text, or a Fact's name or keys, changes: a
 * cursor move or a line switch starts nothing. While a new layout is made,
 * `previous` is the one to keep drawing.
 */
export function useSemanticGrid(storyId: string, payload: StoryPayload): SemanticGridState {
  const input = useMemo(() => buildGridInput(payload), [payload]);
  const { signature } = input;
  const [made, setMade] = useState<MadeLayout | null>(() => (remembered?.storyId === storyId ? remembered : null));
  const [failed, setFailed] = useState<string | null>(null);
  const small = input.parts.length < MIN_GRID_PARTS;
  const idle = small || made?.signature === signature || failed === signature;

  // Read once when the work starts. A ref, so a payload with the same parts
  // (a line switch) does not stop and start the work again.
  const latest = useRef({ input, made });
  latest.current = { input, made };
  useEffect(() => {
    if (idle) return undefined;
    const { input: { parts, facts }, made: last } = latest.current;
    return makeLayout({ parts, facts, previous: last?.layout ?? null }, (layout) => {
      if (layout === null) {
        setFailed(signature);
        return;
      }
      remembered = { storyId, signature, layout };
      setMade(remembered);
    });
  }, [idle, signature, storyId]);

  const retry = useCallback(() => setFailed(null), []);
  if (small) return { kind: "small", parts: input.parts.length };
  if (made !== null && made.signature === signature) return { kind: "ready", layout: made.layout };
  if (failed === signature) return { kind: "failed", retry };
  return { kind: "working", previous: made?.layout ?? null, parts: input.parts.length };
}
