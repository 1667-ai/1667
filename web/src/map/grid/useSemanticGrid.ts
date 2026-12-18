import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MIN_GRID_PARTS, type SemanticGridLayout } from "../../../../shared/semantic-grid.js";
import type { StoryPayload } from "../../../../shared/types.js";
import { buildGridInput, type GridInput } from "./grid-input.js";
import type { GridWorkerReply, GridWorkerRequest } from "./grid-worker.js";

export type SemanticGridState =
  | { readonly kind: "small"; readonly parts: number }
  | { readonly kind: "working"; readonly previous: SemanticGridLayout | null; readonly parts: number }
  | { readonly kind: "ready"; readonly layout: SemanticGridLayout }
  | { readonly kind: "failed"; readonly retry: () => void };

/** The last layout of the last story, for this tab only: reopening the map is
 * instant, and a new take starts from it. Nothing is stored on disk. */
let remembered: { readonly storyId: string; readonly signature: string; readonly layout: SemanticGridLayout } | null = null;

function rememberedFor(storyId: string): SemanticGridLayout | null {
  return remembered !== null && remembered.storyId === storyId ? remembered.layout : null;
}

type Outcome =
  | { readonly key: string; readonly layout: SemanticGridLayout }
  | { readonly key: string; readonly failed: true };

function startWorker(input: GridInput, previous: SemanticGridLayout | null, done: (reply: GridWorkerReply | null) => void): () => void {
  const worker = new Worker(new URL("./grid-worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (event: MessageEvent<GridWorkerReply>) => done(event.data);
  worker.onerror = () => done(null);
  worker.onmessageerror = () => done(null);
  const request: GridWorkerRequest = {
    requestId: 1,
    input: { parts: input.parts, facts: input.facts, previous }
  };
  worker.postMessage(request);
  return () => worker.terminate();
}

/**
 * The semantic grid of a story. The work starts only when a part's id or
 * text, or a Fact's name or keys, changes: a cursor move, a generation frame
 * or a line switch builds the same input and starts nothing. While a new
 * layout is made, `previous` is the one to keep drawing.
 */
export function useSemanticGrid(storyId: string, payload: StoryPayload): SemanticGridState {
  const input = useMemo(() => buildGridInput(payload), [payload]);
  const [attempt, setAttempt] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const key = `${storyId}|${input.signature}|${attempt}`;
  const small = input.parts.length < MIN_GRID_PARTS;
  const cached = remembered !== null && remembered.storyId === storyId && remembered.signature === input.signature
    ? remembered.layout
    : null;

  // Read once when the work starts. A ref, so a payload with the same parts
  // (a line switch) does not stop and start the work again.
  const latest = useRef(input);
  latest.current = input;
  useEffect(() => {
    if (small || cached !== null) return undefined;
    let current = true;
    const started = latest.current;
    const stop = startWorker(started, rememberedFor(storyId), (reply) => {
      if (!current) return;
      if (reply === null || "error" in reply) {
        setOutcome({ key, failed: true });
        return;
      }
      remembered = { storyId, signature: started.signature, layout: reply.layout };
      setOutcome({ key, layout: reply.layout });
    });
    return () => {
      current = false;
      stop();
    };
  }, [key, small, cached, storyId]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  if (small) return { kind: "small", parts: input.parts.length };
  if (cached !== null) return { kind: "ready", layout: cached };
  if (outcome !== null && outcome.key === key) {
    return "failed" in outcome ? { kind: "failed", retry } : { kind: "ready", layout: outcome.layout };
  }
  return { kind: "working", previous: rememberedFor(storyId), parts: input.parts.length };
}
