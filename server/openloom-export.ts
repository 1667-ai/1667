import path from "node:path";
import {
  isTextBlock, serializeOpenLoom, type Edge, type Fields,
  type LoomNode, type OpenLoomDocument, type Tree
} from "@1667-ai/openloom";
import { activePath } from "../shared/story-tree.js";
import { MAX_IMPORT_BYTES, type Story, type StoryNode, type Tag } from "../shared/types.js";
import { readOpenLoomSource } from "./openloom-source.js";
import { ServiceError } from "./errors.js";
import { portableTokens } from "./openloom-content.js";
import {
  contextFacts, namespace, NAMESPACE, paragraphPrefix, PRIVATE_DATA_NOTICE, routes, storyFields, takeFields, takeText
} from "./openloom-tree.js";
import type { StoryStore } from "./stories.js";
import { hydrateStoryNodes } from "./story-codec.js";
import { reusableTokenProbabilityId } from "./story-node-text.js";
import { StoryObjectStore } from "./story-objects.js";
import { REVISION_ONE } from "./story-v6-scalars.js";

function edge(parent: string, child: string): Edge {
  return { type: "continuation", sources: [{ nodeId: parent }], targetNodeId: child };
}

function checkSize(bytes: number) {
  if (bytes > MAX_IMPORT_BYTES) throw new ServiceError(413, "The Open Loom file exceeds the 1667 import limit.");
}

/** Keep the unchanged prefix and suffix in their original blocks. */
function editedBlocks(source: LoomNode, text: string, notices: Set<string>) {
  const before = source.content.filter(isTextBlock).map(block => block.text).join("");
  let start = 0;
  let end = before.length;
  let after = text.length;
  while (start < end && before[start] === text[start]) start++;
  while (end > start && after > start && before[end - 1] === text[after - 1]) {
    end--;
    after--;
  }
  let offset = 0;
  let placed = false;
  const content = source.content.map(block => {
    if (!isTextBlock(block)) return block;
    const left = offset;
    offset += block.text.length;
    if (offset <= start && offset < before.length || left >= end && placed) return block;
    const insert = placed ? "" : text.slice(start, after);
    if (placed && left < end) notices.add("An edit spans several text blocks. Check the positions of media.");
    placed = true;
    return {
      ...block, text: block.text.slice(0, Math.max(0, start - left)) + insert
        + block.text.slice(Math.max(0, end - left))
    };
  });
  if (!placed) content.push({ type: "text", text });
  return content;
}

function restoreEdges(
  tree: Tree, edges: Edge[], nodes: Map<string, LoomNode>, sourceIds: Map<string, string>, notices: Set<string>
) {
  const originals = new Map<string, Map<string, Edge[]>>();
  const annotations: Edge[] = [];
  for (const old of tree.edges) {
    if (old.type !== "continuation") {
      if (nodes.has(old.targetNodeId) && old.sources.every(item => nodes.has(item.nodeId))) annotations.push(old);
      continue;
    }
    const parents = originals.get(old.targetNodeId) ?? new Map<string, Edge[]>();
    for (const source of old.sources) {
      if ((source.role ?? "primary") !== "primary") continue;
      const previous = parents.get(source.nodeId) ?? [];
      if (previous.at(-1) !== old) previous.push(old);
      parents.set(source.nodeId, previous);
    }
    originals.set(old.targetNodeId, parents);
  }
  const seen = new Set<Edge>();
  for (const [index, current] of edges.entries()) {
    const parent = current.sources[0]!.nodeId;
    const originalParent = sourceIds.get(parent);
    const originalChild = sourceIds.get(current.targetNodeId);
    if (originalParent === undefined || originalChild === undefined) continue;
    const matches = originals.get(originalChild)?.get(originalParent) ?? [];
    for (const [position, old] of matches.entries()) {
      const sources = old.sources.flatMap(item => {
        if ((item.role ?? "primary") !== "primary") return nodes.has(item.nodeId) ? [item] : [];
        return item.nodeId === originalParent ? [{ ...item, nodeId: parent }] : [];
      });
      const updated = { ...old, sources, targetNodeId: current.targetNodeId };
      if (seen.has(old)) delete updated.id;
      if (sources.length !== old.sources.length || (seen.has(old) && old.id)) {
        notices.add("Some connections now have separate sources or IDs.");
      }
      seen.add(old);
      if (position === 0) edges[index] = updated;
      else annotations.push(updated);
    }
  }
  edges.push(...annotations);
}

async function exportNode(
  objects: StoryObjectStore, node: StoryNode, tag: Tag | undefined, source: LoomNode | undefined,
  translate: (id: string) => string, notices: Set<string>, separate: boolean
) {
  const prefix = source ? paragraphPrefix(source) : separate ? "\n\n" : "";
  const role = node.human ? "human" : node.attribution || node.editedByUser || node.model === "imported"
    ? "mixed" : "model";
  const item: LoomNode = {
    ...source, id: translate(node.id), createdAt: node.createdAt,
    author: source?.author ?? { role }, content: [{ type: "text", text: prefix + node.text }]
  };
  const extra: Fields = {
    ...(source && namespace(source)),
    take: { ...takeFields(node, translate), activeChildId: node.activeChildId && translate(node.activeChildId) }
  };
  if (prefix) extra.paragraphBreak = true;
  else delete extra.paragraphBreak;
  delete extra.tag;
  delete extra.probabilities;
  const meta = { ...source?.meta };
  delete meta.bookmarked;
  delete meta.bookmarkLabel;
  if (tag) {
    meta.bookmarked = true;
    meta.bookmarkLabel = tag.name;
    extra.tag = { color: tag.color, status: tag.status, createdAt: tag.createdAt };
  }
  if (!tag && source?.meta?.tags?.length) meta.bookmarked = false;
  if (Object.keys(meta).length || source?.meta) item.meta = meta;
  const unchanged = source && takeText(source) === node.text;
  if (source) {
    if (unchanged) item.content = source.content.slice();
    else {
      if (source.meta?.excluded) {
        // The user edited a blank placeholder. Do not expose its original
        // text or media to a model when this new passage is imported.
        if (item.meta) delete item.meta.excluded;
        notices.add("New prose replaced an excluded passage and its media.");
      } else {
        item.content = editedBlocks(source, prefix + node.text, notices);
      }
      if (item.generation) {
        delete item.generation;
        notices.add("Edited takes omit the original generation evidence.");
      }
      item.author = { role: source.author.role === "human" ? "human" : "mixed" };
    }
  } else if (role === "model" && node.model) {
    item.generation = { model: node.model };
  }
  const recordId = reusableTokenProbabilityId(node);
  if (recordId) {
    const record = await objects.readTokenProbabilities(recordId);
    const aligned = node.text.startsWith(record.steps.map(step => step.token).join(""), record.textOffset);
    if (aligned) extra.probabilities = record;
    else notices.add("1667 omitted token data that no longer matches the text.");
    if (aligned && (!unchanged || !item.generation?.tokens)) {
      const tokens = portableTokens(node.text, record);
      if (tokens && isTextBlock(item.content[0]!) && item.content[0].text === prefix + node.text) {
        if (prefix) tokens.startByte = (tokens.startByte ?? 0) + Buffer.byteLength(prefix);
        if (item.author.role !== "model") item.author = { ...item.author, role: "mixed" };
        item.generation = { ...item.generation, tokens };
      }
    }
  }
  if (node.generationRecordIds?.length || node.reasoning) {
    notices.add("1667 omits local Generation Records and reasoning.");
  }
  if (!source?.content.some(block => block.type === "image")) {
    for (const attachment of node.imageAttachments ?? []) {
      const bytes = await objects.readImage(attachment.objectId);
      item.content.push({
        type: "image", mimeType: attachment.mediaType, width: attachment.width, height: attachment.height,
        ref: "data:" + attachment.mediaType + ";base64," + bytes.toString("base64")
      });
    }
  }
  item.extensions = { ...source?.extensions, [NAMESPACE]: extra };
  return item;
}

async function exportTree(story: Story, objects: StoryObjectStore, notices: Set<string>, source?: Tree) {
  const original = new Map<string, LoomNode>();
  const occurrences = source ? routes(source, story.id).occurrences : [];
  const names = new Map<string, string>();
  const live = new Map(story.nodes.map(node => [node.id, node]));
  const reserved = new Set(Object.keys(source?.nodes ?? {}));
  for (const item of source?.edges ?? []) if (item.id) reserved.add(item.id);
  if (source) {
    const used = new Set<string>();
    for (const entry of occurrences) {
      if (!live.has(entry.local)) continue;
      original.set(entry.local, entry.source);
      if (used.has(entry.source.id)) {
        notices.add("Shared continuations now have separate IDs on each route.");
      } else {
        names.set(entry.local, entry.source.id);
        used.add(entry.source.id);
      }
    }
  }
  function allocate(id: string) {
    while (reserved.has(id)) id += "-";
    reserved.add(id);
    return id;
  }
  for (const id of live.keys()) if (!names.has(id)) names.set(id, allocate(id));
  const translate = (id: string) => names.get(id) ?? id;
  const tags = new Map(story.tags.map(tag => [tag.nodeId, tag]));
  const nodes = new Map<string, LoomNode>();
  const edges: Edge[] = [];
  const roots: string[] = [];
  let size = 0;
  for (const node of story.nodes) {
    const parent = node.parentId === null ? undefined : live.get(node.parentId);
    const separate = (!source || source.mode === "buffer") && Boolean(parent?.text && node.text);
    const item = await exportNode(objects, node, tags.get(node.id), original.get(node.id), translate, notices, separate);
    size += Buffer.byteLength(JSON.stringify(item));
    checkSize(size);
    nodes.set(item.id, item);
    if (node.parentId === null) roots.push(item.id);
    else edges.push(edge(translate(node.parentId), item.id));
  }
  for (const node of nodes.values()) {
    if (node.editedFrom !== undefined && !nodes.has(node.editedFrom)) delete node.editedFrom;
  }
  if (source) {
    const sourceIds = new Map(Array.from(original, ([local, node]) => [translate(local), node.id]));
    restoreEdges(source, edges, nodes, sourceIds, notices);
  }
  const extra: Fields = {
    ...(source && namespace(source)),
    story: { ...storyFields(story, translate), activeRootId: story.activeRootId && translate(story.activeRootId) }
  };
  // Context entries become editable Fact States. Do not retain obsolete
  // instructions after the user edits or removes a Fact.
  if (source && Array.isArray(extra.contextEntries)) {
    const converted = contextFacts(source, story, occurrences, notices);
    if (converted.size) {
      const remaining = extra.contextEntries.filter((_, index) => !converted.has(index));
      if (remaining.length) extra.contextEntries = remaining;
      else delete extra.contextEntries;
      notices.add("1667 saved the supported context entries as Fact States.");
    }
  }
  delete extra.syntheticRoot;
  if (!nodes.size || (nodes.size > 1 && !edges.length)) {
    const id = allocate("1667-root");
    extra.syntheticRoot = id;
    nodes.set(id, { id, author: { role: "human" }, content: [{ type: "text", text: "" }] });
    for (const child of roots.splice(0)) edges.push(edge(id, child));
    roots.push(id);
  }
  const tree: Tree = {
    ...source, id: source?.id ?? story.id, title: story.title,
    ...(source ? {} : { mode: "buffer" }),
    createdAt: story.createdAt, updatedAt: story.updatedAt, rootNodeIds: roots,
    nodes: Object.fromEntries(nodes), edges, extensions: { ...source?.extensions, [NAMESPACE]: extra }
  };
  delete tree.currentNodeId;
  delete tree.currentPath;
  const selected = activePath(story).at(-1);
  if (selected) tree.currentNodeId = translate(selected.id);
  return tree;
}

export async function exportDocument(store: StoryStore, root: string, id: string) {
  const { story, aggregateVersion } = await store.loadVersioned(id);
  const directory = path.join(root, "stories", story.id);
  const original = await readOpenLoomSource(directory, story.id);
  const filename = (story.title.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "story")
    + ".openloom";
  const notices = new Set<string>();
  if (original) {
    notices.add(PRIVATE_DATA_NOTICE);
    if (aggregateVersion?.kind === "v6" && aggregateVersion.revision === REVISION_ONE) {
      return { filename, jsonText: original.jsonText, fidelity: Array.from(notices) };
    }
  }
  if (story.asideDocumentId || story.asideSessionRefs?.length || story.asideUnanchoredSessionRefs?.length) {
    notices.add("Side Notes were not exported.");
  }
  await hydrateStoryNodes(story, story.nodes.map(node => node.id));
  const tree = await exportTree(story, new StoryObjectStore(directory), notices, original?.document.trees[0]);
  const draft = Object.values(tree.nodes).some(({ generation }) =>
    generation?.tokens || generation?.request || generation?.finishReason);
  const document: OpenLoomDocument = {
    ...original?.document, format: "open-loom", version: draft ? "2.1" : "2.0", trees: [tree],
    generator: { name: "1667" }, exportedAt: new Date().toISOString()
  };
  const jsonText = serializeOpenLoom(document);
  checkSize(Buffer.byteLength(jsonText));
  return { filename, jsonText, fidelity: Array.from(notices) };
}
