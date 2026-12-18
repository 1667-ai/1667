import { countWords } from "./story-text.js";
import { nodeStubHasInstruction, nodeStubPreviewText } from "./node-stub.js";
import type { NodeStub, StoryNode, StoryPayload } from "./types.js";

/** A successful write names its take even if another line is now active.
 * Older adapters can still supply an unambiguous match. */
export function findCreatedTake(
  payload: StoryPayload,
  knownNodeIds: ReadonlySet<string>,
  parentId: string | null,
  instruction: string,
  text: string
): StoryNode | undefined {
  const id = payload.createdNodeId;
  const active = payload.path.find((node) => id !== undefined ? node.id === id :
    !knownNodeIds.has(node.id)
    && node.parentId === parentId
    && node.instruction === instruction
    && node.text === text
  );
  if (active !== undefined) return active;
  const candidates = payload.nodes.filter((node) => id !== undefined ? node.id === id :
    !knownNodeIds.has(node.id)
    && node.parentId === parentId
    && matchesCreatedTake(node, instruction, text)
  );
  const stub = candidates.length === 1 ? candidates[0] : undefined;
  if (stub === undefined) return undefined;
  return {
    id: stub.id,
    parentId,
    instruction,
    text,
    model: "human",
    createdAt: stub.lastTouched,
    activeChildId: stub.activeChildId,
    ...(stub.human === true ? { human: true as const } : {})
  };
}

function matchesCreatedTake(stub: NodeStub, instruction: string, text: string): boolean {
  return stub.preview === nodeStubPreviewText(text)
    && stub.words === countWords(text)
    && stub.hasInstruction === nodeStubHasInstruction(instruction);
}
