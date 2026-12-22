import path from "node:path";
import { parseOpenLoom } from "@1667-ai/openloom";
import { MAX_IMPORT_BYTES } from "../shared/types.js";
import { readBoundedRegularFile } from "./data-directory-file-read.js";
import { requireDurableCommit, unlinkDurable, writeDurableFile } from "./story-lifecycle.js";

const SOURCE_FILE = "openloom.json";

// This is a private storage envelope. Keep the validated source verbatim so
// opening a story never changes a future-version document or its formatting.
function sourcePrefix(storyId: string): string {
  return `{"storyId":${JSON.stringify(storyId)},"document":`;
}

export async function writeOpenLoomSource(directory: string, storyId: string, text: string) {
  await writeDurableFile(path.join(directory, SOURCE_FILE), sourcePrefix(storyId) + text + "}", 0o600);
}

export async function readOpenLoomSource(directory: string, storyId: string) {
  const prefix = sourcePrefix(storyId);
  let bytes: Buffer;
  try {
    bytes = await readBoundedRegularFile(
      path.join(directory, SOURCE_FILE), MAX_IMPORT_BYTES + Buffer.byteLength(prefix) + 1,
      { requirePrivate: true }
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const stored = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!stored.startsWith(prefix) || !stored.endsWith("}")) {
    throw new Error("Open Loom source does not match this story.");
  }
  const jsonText = stored.slice(prefix.length, -1);
  return { document: parseOpenLoom(jsonText), jsonText };
}

export async function removeOpenLoomSource(directory: string) {
  try {
    requireDurableCommit(await unlinkDurable(path.join(directory, SOURCE_FILE)), "Removing Open Loom source");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
