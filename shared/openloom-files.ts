import { MAX_IMPORT_BYTES } from "./types.js";

/** Validate all references before the first durable, single-story operation. */
export async function* openLoomTrees(text: string): AsyncGenerator<string> {
  const { parseOpenLoom } = await import("@1667-ai/openloom");
  const document = parseOpenLoom(text);
  if (document.trees.length === 1) {
    yield text;
    return;
  }
  // Each story needs its own copy of global agents and extensions.
  const encoder = new TextEncoder();
  const header = JSON.stringify({ ...document, trees: [] });
  if (encoder.encode(header).length * (document.trees.length - 1) + encoder.encode(text).length > MAX_IMPORT_BYTES) {
    throw new Error("The separate Open Loom trees exceed the import limit.");
  }
  for (const tree of document.trees) {
    const usesDraft = tree.currentPath || Object.values(tree.nodes).some(({ generation }) =>
      generation?.request || generation?.tokens || generation?.finishReason);
    const version = document.version === "2.1" && !usesDraft ? "2.0" : document.version;
    yield JSON.stringify({ ...document, version, trees: [tree] });
  }
}
