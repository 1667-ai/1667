import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat, statfs, truncate, unlink } from "node:fs/promises";
import path from "node:path";
import type { PinnedFile } from "./catalog.js";

/** Free space that must stay on the disk after a download. */
const DISK_RESERVE_BYTES = 1_000_000_000;
const ATTEMPTS = 5;
/** A connection that sends nothing for this long is dead. */
const STALL_MS = 30_000;

export async function hasFile(target: string, bytes: number): Promise<boolean> {
  return await fileSize(target) === bytes;
}

/** The size of the file, or of the part that a lost download left. */
export async function storedBytes(target: string): Promise<number> {
  return await fileSize(target) || await fileSize(partOf(target));
}

export async function deleteFile(target: string): Promise<void> {
  await rm(target, { force: true });
  await rm(partOf(target), { force: true });
}

function partOf(target: string): string {
  return `${target}.part`;
}

/**
 * Downloads one pinned file to `target`. A part that is already there, from a
 * lost connection or an earlier run, is kept and continued. The checksum covers
 * the whole file before it gets its name, so a file under `target` is good.
 */
export async function downloadFile(
  file: PinnedFile,
  target: string,
  onProgress: (receivedBytes: number) => void,
  signal: AbortSignal
): Promise<void> {
  if (await hasFile(target, file.bytes)) return;
  await mkdir(path.dirname(target), { recursive: true });
  const part = partOf(target);
  let received = await fileSize(part);
  if (received > file.bytes) {
    await truncate(part, 0);
    received = 0;
  }
  await requireSpace(path.dirname(target), file.bytes - received);

  const hash = createHash("sha256");
  if (received > 0) {
    for await (const chunk of createReadStream(part, { signal })) hash.update(chunk as Buffer);
  }
  onProgress(received);

  const output = await open(part, "a");
  try {
    for (let failures = 0; received < file.bytes;) {
      signal.throwIfAborted();
      try {
        for await (const chunk of body(file, received, signal)) {
          await output.writeFile(chunk);
          hash.update(chunk);
          received += chunk.length;
          failures = 0;
          onProgress(received);
        }
        if (received < file.bytes) throw new Error("the connection closed early");
      } catch (error) {
        signal.throwIfAborted();
        failures += 1;
        if (failures >= ATTEMPTS) {
          throw new Error(`The download stopped: ${message(error)}. Try again to continue where it stopped.`);
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000 * failures));
      }
    }
  } finally {
    await output.close();
  }
  if (received !== file.bytes || hash.digest("hex") !== file.sha256) {
    await unlink(part);
    throw new Error("The downloaded file is damaged. Try again.");
  }
  await rename(part, target);
}

async function* body(file: PinnedFile, from: number, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(), STALL_MS);
  try {
    const response = await fetch(file.url, {
      headers: from === 0 ? {} : { range: `bytes=${from}-` },
      signal: AbortSignal.any([signal, stalled.signal])
    });
    if (response.status !== (from === 0 ? 200 : 206) || response.body === null) {
      await response.body?.cancel();
      throw new Error(`the server answered ${response.status}`);
    }
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(timer);
      yield chunk;
      timer = setTimeout(() => stalled.abort(), STALL_MS);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function requireSpace(directory: string, neededBytes: number): Promise<void> {
  const disk = await statfs(directory);
  const free = disk.bavail * disk.bsize;
  if (free >= neededBytes + DISK_RESERVE_BYTES) return;
  throw new Error(
    `The disk is too full: ${gigabytes(neededBytes + DISK_RESERVE_BYTES)} needed, ${gigabytes(free)} free.`
  );
}

function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

async function fileSize(target: string): Promise<number> {
  try {
    return (await stat(target)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
