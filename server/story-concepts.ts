import path from "node:path";
import { setImmediate } from "node:timers/promises";
import type { ConceptReport } from "../shared/concept-tags.js";
import type { ConceptSettings } from "../shared/concept-settings.js";
import { parseStoryAggregateVersion } from "../shared/story-aggregate-version.js";
import { activePath } from "../shared/story-tree.js";
import type { Story, StoryNode } from "../shared/types.js";
import { alignUtf16Boundary } from "../shared/unicode.js";
import {
  checkConceptSize, parseTakeConcepts, readConceptIndex, semanticConcepts, writeConceptIndex, type ConceptIndex
} from "./concept-index.js";
import { ProviderError, ServiceError } from "./errors.js";
import { providerFetch } from "./provider-fetch.js";
import { boundedText } from "./provider-json.js";
import type { StoryStore } from "./stories.js";
import { sameStoryAggregateVersion } from "./story-aggregate-state.js";
import { hydrateStoryNodes } from "./story-codec.js";
import { sha256 } from "./story-format.js";

function* passages(node: StoryNode) {
  let offset = 0;
  for (const paragraph of node.text.split(/(?:\r?\n[ \t]*){2,}/u)) {
    const base = node.text.indexOf(paragraph, offset);
    offset = base + paragraph.length;
    let start = base + paragraph.length - paragraph.trimStart().length;
    const limit = base + paragraph.trimEnd().length;
    while (start < limit) {
      let end = limit;
      if (end - start > 1600) {
        const window = node.text.slice(start, start + 1600);
        const breakAt = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
        const space = window.lastIndexOf(" ");
        end = alignUtf16Boundary(node.text, start + (breakAt >= 800 ? breakAt + 1 : space >= 800 ? space : 1600));
      }
      yield { id: node.id, start, end, text: node.text.slice(start, end) };
      start = end;
      while (start < limit && /\s/u.test(node.text[start]!)) start++;
    }
  }
}

async function requestConcepts(url: string, input: string[], signal: AbortSignal) {
  try {
    const response = await providerFetch(url, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "uce-gemma", input, mode: "whole" }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
    }, { allowInsecurePrivateHttp: true });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderError("Concept endpoint returned HTTP " + response.status + ".");
    }
    const result = JSON.parse(await boundedText(response, 4 * 1024 * 1024, "Concept endpoint"));
    if (result?.model !== "uce-gemma" || typeof result.revision !== "string"
      || !/^[\w.-]{1,128}$/u.test(result.revision)
      || !Array.isArray(result.data) || result.data.length !== input.length) throw new Error();
    const rows = new Map<number, ReturnType<typeof semanticConcepts>>();
    for (const row of result.data) {
      if (!Number.isInteger(row?.index) || row.index < 0 || row.index >= input.length || rows.has(row.index)) {
        throw new Error();
      }
      rows.set(row.index, semanticConcepts(row.concepts));
    }
    return { rows, revision: result.revision as string };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProviderError) throw error;
    throw new ProviderError("Check the concept endpoint. It did not return valid UCE-Gemma tags.");
  }
}

async function* hydratedTakes(story: Story, nodes: StoryNode[], signal: AbortSignal) {
  for (let i = 0; i < nodes.length; i += 32) {
    if (i) await setImmediate();
    signal.throwIfAborted();
    const group = nodes.slice(i, i + 32);
    await hydrateStoryNodes(story, group.map(node => node.id));
    signal.throwIfAborted();
    yield* group;
  }
}

async function analyze(nodes: AsyncIterable<StoryNode>, endpoint: () => Promise<string>, signal: AbortSignal) {
  const index: ConceptIndex = new Map();
  let bytes = 0;
  let revision: string | undefined;
  const batch: Array<{ id: string; start: number; end: number; text: string }> = [];
  async function flush() {
    const result = await requestConcepts(await endpoint(), batch.map(p => p.text), signal);
    if (revision && revision !== result.revision) throw new ProviderError("The concept model changed during analysis.");
    revision = result.revision;
    for (const [i, { id, start, end }] of batch.entries()) {
      const entry = index.get(id)!;
      if (!entry.revision) {
        entry.revision = revision;
        bytes += Buffer.byteLength(JSON.stringify([id, entry]));
      }
      const concepts = result.rows.get(i)!;
      if (concepts.length) {
        const passage = { start, end, concepts };
        bytes += Buffer.byteLength(JSON.stringify(passage)) + Number(entry.passages.length > 0);
        entry.passages.push(passage);
      }
    }
    checkConceptSize(bytes);
    batch.length = 0;
  }
  for await (const node of nodes) {
    if (node.role === "summary" || !node.text.trim()) continue;
    index.set(node.id, { textHash: sha256(node.text), model: "uce-gemma", revision: "", passages: [] });
    for (const passage of passages(node)) {
      batch.push(passage);
      if (batch.length === 32) await flush();
    }
  }
  if (batch.length) await flush();
  if (!index.size) throw new ServiceError(400, "There is no prose to analyze.");
  return index;
}

async function collectPassages(story: Story, entries: ConceptIndex, signal: AbortSignal) {
  const passages: ConceptReport["passages"] = [];
  const current: ConceptIndex = new Map();
  const nodes = story.nodes.filter(node => entries.has(node.id) && node.role !== "summary");
  for await (const node of hydratedTakes(story, nodes, signal)) {
    const saved = entries.get(node.id)!;
    const entry = parseTakeConcepts(saved, node.text);
    // Drop stale passages but remember that the local scan superseded the
    // retained source, even if an edit later restores the original prose.
    if (!entry) {
      if (saved?.textHash && saved.textHash !== sha256(node.text)) {
        current.set(node.id, { ...saved, passages: [] });
      }
      continue;
    }
    current.set(node.id, entry);
    for (const { start, end, concepts } of entry.passages) {
      const text = node.text.slice(start, end).replace(/\s+/gu, " ");
      const excerpt = text.length <= 160 ? text : text.slice(0, alignUtf16Boundary(text, 159)) + "…";
      passages.push({ partId: node.id, excerpt, labels: [...new Set(concepts.map(c => c.label))] });
    }
  }
  return { passages, current };
}

export async function storyConcepts(
  store: StoryStore, root: string, loadSettings: () => Promise<ConceptSettings | undefined>, id: string,
  scope: unknown, partId: unknown, reviewedVersion: unknown, signal: AbortSignal
): Promise<ConceptReport> {
  let version: ReturnType<typeof parseStoryAggregateVersion>;
  try {
    version = parseStoryAggregateVersion(reviewedVersion);
  } catch {
    throw new ServiceError(400, "Invalid story version.");
  }
  signal.throwIfAborted();
  const { story, aggregateVersion } = await store.loadVersioned(id);
  function checkVersion(current: typeof aggregateVersion) {
    if (!current || !sameStoryAggregateVersion(version, current)) {
      throw new ServiceError(409, "The story changed. Open concept tags again.", "revision_conflict");
    }
  }
  checkVersion(aggregateVersion);
  const settings = await loadSettings();
  const directory = path.join(root, "stories", id);
  if (scope === "saved") {
    const { passages } = await collectPassages(story, (await readConceptIndex(directory, id)).entries, signal);
    return { passages, enabled: settings?.enabled === true };
  }
  if (!settings?.enabled) throw new ServiceError(400, "Enable concept tags in Advanced settings first.");
  const endpoint = async () => {
    signal.throwIfAborted();
    checkVersion(await store.currentAggregateVersion(id));
    const current = await loadSettings();
    if (!current?.enabled || current.url !== settings.url) {
      throw new ServiceError(409, "Concept settings changed. Open concept tags again.");
    }
    return current.url;
  };
  const nodes = scope === "line" ? activePath(story) : scope === "part" ? story.nodes.filter(node => node.id === partId)
    : scope === "story" ? story.nodes : [];
  if (!nodes.length) throw new ServiceError(400, "Select a part, a line or all takes.");
  const results = await analyze(hydratedTakes(story, nodes, signal), endpoint, signal);
  return store.withLock(id, async () => {
    await endpoint();
    const { entries } = await readConceptIndex(directory, id);
    for (const [key, tags] of results) entries.set(key, tags);
    const { passages, current } = await collectPassages(story, entries, signal);
    signal.throwIfAborted();
    await writeConceptIndex(directory, id, current, true);
    return { passages, enabled: true };
  });
}
