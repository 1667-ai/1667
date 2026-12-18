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
  const active = payload.path.find(node => id !== undefined ? node.id === id : node.parentId === parentId);
  const matches = id === undefined ? createdTakeStubMatcher(instruction, text) : null;
  const candidates = payload.nodes.filter((node) => matches === null ? node.id === id :
    !knownNodeIds.has(node.id)
    && node.parentId === parentId
    && (node.id === active?.id
      ? active.instruction === instruction && active.text === text
      : matches(node))
  );
  const stub = candidates.length === 1 ? candidates[0] : undefined;
  if (stub === undefined) return undefined;
  if (active?.id === stub.id) return active;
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

/** Rule out unrelated siblings before reading any off-line prose. */
export function createdTakeStubMatcher(instruction: string, text: string): (stub: NodeStub) => boolean {
  const preview = nodeStubPreviewText(text);
  const words = countWords(text);
  const hasInstruction = nodeStubHasInstruction(instruction);
  return stub => stub.preview === preview && stub.words === words && stub.hasInstruction === hasInstruction;
}
