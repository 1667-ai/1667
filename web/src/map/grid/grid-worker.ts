import { createSemanticGrid, type SemanticGridInput, type SemanticGridLayout } from "../../../../shared/semantic-grid.js";

/**
 * The grid layout runs here, off the page's thread, so typing, scrolling and
 * keys stay quick while a story of many thousand parts is placed. A worker
 * makes one layout; a throw reaches the page as the worker's `error` event.
 */
interface WorkerScope {
  onmessage: ((event: MessageEvent<SemanticGridInput>) => void) | null;
  postMessage(layout: SemanticGridLayout): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event) => scope.postMessage(createSemanticGrid(event.data));
