import { createSemanticGrid, type SemanticGridInput, type SemanticGridLayout } from "../../../../shared/semantic-grid.js";

/**
 * The grid layout runs here, off the page's thread, so typing, scrolling and
 * keys stay quick while a story of many thousand parts is placed.
 */
export interface GridWorkerRequest {
  readonly requestId: number;
  readonly input: SemanticGridInput;
}

export type GridWorkerReply =
  | { readonly requestId: number; readonly layout: SemanticGridLayout }
  | { readonly requestId: number; readonly error: string };

interface WorkerScope {
  onmessage: ((event: MessageEvent<GridWorkerRequest>) => void) | null;
  postMessage(message: GridWorkerReply): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => {
  const { requestId, input } = event.data;
  try {
    scope.postMessage({ requestId, layout: createSemanticGrid(input) });
  } catch (error) {
    scope.postMessage({ requestId, error: error instanceof Error ? error.message : String(error) });
  }
};
