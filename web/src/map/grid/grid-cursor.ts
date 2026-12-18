import type { StoryPayload } from "../../../../shared/types.js";
import { resolveCursorNode } from "../map-view-model.js";
import { isGridPart } from "./grid-input.js";

/** The grid cursor: the node's own tile, else its line's end, else the nearest
 * ancestor that is a tile, else the fallback, else the first part. A chapter
 * summary and the pending take have no tile. (Not in `map-view-model.ts`: the
 * keys help reads that module on the first load.) */
export function resolveGridCursor(
  payload: StoryPayload,
  nodeId: string | null,
  fallbackId: string | null
): string | null {
  const parts = new Set(payload.nodes.filter(isGridPart).map((node) => node.id));
  return resolveCursorNode(payload, (id) => parts.has(id), nodeId, fallbackId, parts.values().next().value ?? null);
}
