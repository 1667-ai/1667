import { copiedLineFingerprintSource } from "../shared/story-text.js";
import type { PasteStoryLineRequest, StoryPayload } from "../shared/types.js";
import { textHash } from "./api.js";

export interface StoryLineClipboard {
  readonly storyId: string;
  readonly sourceNodeId: string;
  readonly expectedLeafId: string;
  readonly fingerprint: Promise<string | null>;
  readonly parts: number;
}

/** Publish the selection synchronously. A later copy always wins, even
 * when the first digest finishes last. Only paste waits for the digest. */
export function copyStoryLine(payload: StoryPayload, sourceNodeId: string): StoryLineClipboard | null {
  const index = payload.path.findIndex(node => node.id === sourceNodeId);
  if (index < 0 || index === payload.path.length - 1) return null;
  const chain = payload.path.slice(index + 1);
  return {
    storyId: payload.id,
    sourceNodeId,
    expectedLeafId: chain.at(-1)!.id,
    fingerprint: textHash(copiedLineFingerprintSource(chain)).catch(() => null),
    parts: chain.length
  };
}

export async function pasteRequest(clip: StoryLineClipboard): Promise<PasteStoryLineRequest> {
  const { sourceNodeId, expectedLeafId } = clip;
  const expectedLineFingerprint = await clip.fingerprint;
  if (expectedLineFingerprint === null) throw new Error("Cannot verify the copied story line. Copy it again.");
  return { sourceNodeId, expectedLeafId, expectedLineFingerprint };
}
