import path from "node:path";
import { hasUnpairedSurrogate } from "../shared/unicode.js";
import { readBoundedMutableAuthorityFile } from "./data-directory-file-read.js";
import { ServiceError } from "./errors.js";
import { sha256 } from "./story-format.js";
import { requireDurableCommit, unlinkDurable, writeDurableAtomic } from "./story-lifecycle.js";

const FILE = "concepts.json";
const MAX_BYTES = 8 * 1024 * 1024;

interface Concept {
  id: number;
  label: string;
  score: number;
}

export interface TakeConcepts {
  textHash: string;
  model: "uce-gemma";
  revision: string;
  passages: { start: number; end: number; concepts: Concept[] }[];
}

export type ConceptIndex = Map<string, TakeConcepts>;

function validLabel(label: unknown): label is string {
  return typeof label === "string" && label.length <= 256 && label.trim().length > 0
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(label) && !hasUnpairedSurrogate(label);
}

export function semanticConcepts(value: unknown): Concept[] {
  if (!Array.isArray(value) || value.length > 128) throw new Error("Invalid concepts.");
  const concepts: Concept[] = [];
  for (const item of value) {
    if (item?.category === "lexical" || item?.category === "language_structure") continue;
    if ((item?.category !== undefined && item.category !== "semantic")
      || !validLabel(item?.label) || !Number.isSafeInteger(item.id) || item.id < 0
      || !Number.isFinite(item.score) || (Number.isInteger(item.score) && !Number.isSafeInteger(item.score))) {
      throw new Error("Invalid concept.");
    }
    concepts.push({ id: item.id, label: item.label.trim(), score: item.score });
  }
  return concepts;
}

// Copy known fields only. An extension cannot supply settings or an endpoint.
export function parseTakeConcepts(value: unknown, text: string): TakeConcepts | undefined {
  const data = value as TakeConcepts;
  if (data?.model !== "uce-gemma" || !validLabel(data.revision) || !Array.isArray(data.passages)
    || data.textHash !== sha256(text)) return;
  let previous = 0;
  const passages: TakeConcepts["passages"] = [];
  try {
    for (const p of data.passages) {
      if (!Number.isSafeInteger(p?.start) || !Number.isSafeInteger(p.end) || p.start < previous
        || p.end <= p.start || p.end > text.length || hasUnpairedSurrogate(text.slice(p.start, p.end))) return;
      previous = p.end;
      const concepts = semanticConcepts(p.concepts);
      if (concepts.length) passages.push({ start: p.start, end: p.end, concepts });
    }
  } catch {
    return;
  }
  return { model: data.model, revision: data.revision, textHash: data.textHash, passages };
}

export async function readConceptIndex(directory: string, storyId: string) {
  let data;
  try {
    const bytes = await readBoundedMutableAuthorityFile(path.join(directory, FILE), MAX_BYTES, { requirePrivate: true });
    data = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { modified: false, entries: new Map<string, TakeConcepts>() };
    throw error;
  }
  if (data.storyId !== storyId || !Array.isArray(data.entries)) throw new Error("Invalid concept tag file.");
  return { modified: data.modified === true, entries: new Map<string, TakeConcepts>(data.entries) };
}

export function checkConceptSize(bytes: number) {
  if (bytes > MAX_BYTES) throw new ServiceError(413, "Too many concept tags for one story.");
}

export function checkReimportSize(index: ConceptIndex) {
  // Open Loom import assigns a 56-byte story ID and 64-byte SHA-256 take
  // IDs. Empty overrides exist only on disk and do not enter the export.
  const storyId = "0".repeat(56);
  const takeId = "0".repeat(64);
  const entries = [...index.values()].filter(tags => tags.passages.length).map(tags => [takeId, tags]);
  checkConceptSize(Buffer.byteLength(JSON.stringify({ storyId, modified: false, entries })));
}

export async function writeConceptIndex(directory: string, storyId: string, index: ConceptIndex, modified: boolean) {
  const data = JSON.stringify({ storyId, modified, entries: [...index] });
  checkConceptSize(Buffer.byteLength(data));
  if (modified) checkReimportSize(index);
  requireDurableCommit(await writeDurableAtomic(path.join(directory, FILE), data, 0o600), "Saving concept tags");
}

export async function removeConceptIndex(directory: string) {
  try {
    requireDurableCommit(await unlinkDurable(path.join(directory, FILE)), "Removing concept tags");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
