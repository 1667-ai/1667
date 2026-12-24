import { OpenLoomError, parseOpenLoom, type Tree } from "@1667-ai/openloom";
import { createDurableMutationId } from "../shared/durable-mutation-id.js";
import {
  assertPromptReadyStoryPayload, assertStoryNode, MAX_IMPORT_BYTES,
  type Story, type StoryNode, type Tag
} from "../shared/types.js";
import { ServiceError } from "./errors.js";
import { importImages, importTokens } from "./openloom-content.js";
import {
  contextFacts, fields, namespace, PRIVATE_DATA_NOTICE, routes, storyFields, takeFields
} from "./openloom-tree.js";
import type { StoryCreationMutationStore } from "./story-creation-mutation.js";
import { sha256, StoryFormatError } from "./story-format.js";
import { storyIdForMutation } from "./story-identity.js";
import { parseTakeConcepts, writeConceptIndex, type ConceptIndex } from "./concept-index.js";
import { writeOpenLoomSource } from "./openloom-source.js";
import { buildStoryPayload } from "./story-payload.js";

function creationRequest(jsonText: string) {
  const mutationId = createDurableMutationId();
  return {
    mutationId, transportOperationId: createDurableMutationId(),
    fingerprint: sha256(jsonText), scope: "story:" + storyIdForMutation(mutationId),
    expectedAggregateVersion: { kind: "absent" }
  };
}

function timestamp(value: string | undefined, fallback: string) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : fallback;
}

function readStory(tree: Tree, id: string, notices: Set<string>) {
  const { occurrences, selected, translate, first } = routes(tree, id);
  if (occurrences.length > first.size) notices.add("Shared continuations open as separate takes on each route.");
  const now = new Date().toISOString();
  const native = fields(namespace(tree).story);
  const story: Story = {
    id, title: tree.title.normalize("NFC") || "Untitled story",
    createdAt: timestamp(tree.createdAt, now), updatedAt: timestamp(tree.updatedAt, now),
    nodes: [], activeRootId: occurrences[0]?.local ?? null,
    tags: [], recentNodeIds: [], facts: [], chapterBreaks: [],
    ...storyFields(native as unknown as Story, translate)
  };
  if (native.facts === undefined) story.facts = [...contextFacts(tree, story, occurrences, notices).values()];
  // External identifiers are not suitable as local HTTP path segments.
  for (const [index, fact] of story.facts.entries()) {
    fact.id = sha256(id + ":fact:" + index);
    fact.states = fact.states.map((state, number) => ({ ...state, id: sha256(fact.id + ":" + number) }));
  }
  const chapters = new Map<string, string>();
  for (const [index, item] of story.chapterBreaks.entries()) {
    if (typeof item.id !== "string" || chapters.has(item.id)) throw new ServiceError(400, "Invalid chapter ID.");
    const local = sha256(id + ":chapter:" + index);
    chapters.set(item.id, local);
    item.id = local;
  }
  if (native.activeRootId === null) story.activeRootId = null;
  const byId = new Map<string, StoryNode>();
  for (const { local, source, text, parent, children } of occurrences) {
    const extra = namespace(source);
    const take = fields(extra.take);
    const choice = take.activeChildId;
    const preferred = choice === undefined ? children[0] : children.find(child => child.source.id === choice);
    const node: StoryNode = {
      id: local, parentId: parent?.local ?? null, text,
      model: source.generation?.model?.normalize("NFC") || "imported", instruction: "",
      createdAt: timestamp(source.createdAt, story.createdAt), activeChildId: preferred?.local ?? null,
      ...(source.author.role === "human" && !extra.take ? { human: true } : {}),
      ...(source.meta?.excluded ? {} : takeFields(take as unknown as StoryNode, translate))
    };
    if (node.chapterBreakId !== undefined) {
      const chapterId = chapters.get(node.chapterBreakId);
      if (!chapterId) throw new ServiceError(400, "Invalid chapter reference.");
      node.chapterBreakId = chapterId;
    }
    assertStoryNode(node);
    if (source.meta?.excluded) notices.add("Excluded passages remain only in the Open Loom source.");
    else importTokens(node, source, notices);
    byId.set(local, node);
    story.nodes.push(node);
    if (source.meta && source.meta.bookmarked !== false &&
      (source.meta.bookmarked || source.meta.bookmarkLabel || source.meta.tags?.length)) {
      const tag = fields(extra.tag) as Partial<Tag>;
      const label = source.meta.bookmarkLabel || source.meta.tags?.[0] || "Bookmark";
      story.tags.push({
        nodeId: local, name: Array.from(label.trim().normalize("NFC") || "Bookmark").slice(0, 80).join(""),
        status: tag.status ?? "", color: tag.color ?? "#4b45c9", createdAt: tag.createdAt ?? node.createdAt
      });
    }
  }
  if (selected) {
    let cursor = selected;
    byId.get(cursor.local)!.activeChildId = null;
    while (cursor.parent) {
      byId.get(cursor.parent.local)!.activeChildId = cursor.local;
      cursor = cursor.parent;
    }
    story.activeRootId = cursor.local;
  }
  assertPromptReadyStoryPayload(buildStoryPayload(story));
  return { story, occurrences };
}

export async function importDocument(creations: StoryCreationMutationStore, jsonText: string, request?: unknown) {
  if (Buffer.byteLength(jsonText) > MAX_IMPORT_BYTES) throw new ServiceError(413, "Request body too large");
  const notices = new Set<string>([PRIVATE_DATA_NOTICE]);
  try {
    const { trees } = parseOpenLoom(jsonText);
    if (trees.length !== 1) throw new ServiceError(400, "Submit one Open Loom tree per story import.");
    let prepared: ReturnType<typeof readStory>;
    const images = new Map<string, import("../shared/image-attachment.js").StoryImageAttachment | null>();
    // Persist the established creation receipt. Older releases read it on
    // the next edit. The request fingerprint still binds the import method.
    const committed = await creations.run(request ?? creationRequest(jsonText), "createStory", id => {
      try {
        prepared = readStory(trees[0]!, id, notices);
        return prepared.story;
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        throw new ServiceError(400, "Invalid 1667 data in the Open Loom tree.");
      }
    }, async (directory, objects) => {
      const concepts: ConceptIndex = new Map();
      for (const [index, entry] of prepared.occurrences.entries()) {
        if (entry.source.meta?.excluded) continue;
        const node = prepared.story.nodes[index]!;
        const tags = parseTakeConcepts(namespace(entry.source).concepts, node.text);
        if (tags && node.role !== "summary") concepts.set(node.id, tags);
        await importImages(entry.source, node, objects, notices, images);
      }
      if (concepts.size) {
        try {
          await writeConceptIndex(directory, prepared.story.id, concepts, false);
        } catch (error) {
          if (!(error instanceof ServiceError && error.status === 413)) throw error;
          notices.add("The concept tags exceed the size limit. They remain only in the Open Loom source.");
        }
      }
      await writeOpenLoomSource(directory, prepared.story.id, jsonText);
    });
    const payload = buildStoryPayload(committed.story, { kind: "v6", revision: committed.result.storyRevision });
    return { payload, fidelity: Array.from(notices) };
  } catch (error) {
    if (error instanceof OpenLoomError) throw new ServiceError(400, error.message);
    if (error instanceof StoryFormatError) throw new ServiceError(400, "Invalid 1667 story metadata.");
    throw error;
  }
}
