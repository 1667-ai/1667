import { isTextBlock, type Fields, type LoomNode, type Tree } from "@1667-ai/openloom";
import { MAX_FACTS, MAX_FACT_STATES, MAX_IMPORT_BYTES, type Story, type StoryNode } from "../shared/types.js";
import { ServiceError } from "./errors.js";
import { sha256 } from "./story-format.js";
import { MAX_STORY_COLLECTION_ITEMS } from "./story-v5-strict.js";

export const NAMESPACE = "ai.1667";
export const PRIVATE_DATA_NOTICE = "The source can contain private prompts, responses and extension data.";

export function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : {};
}

export function namespace(owner: Tree | LoomNode): Fields {
  return fields(owner.extensions?.[NAMESPACE]);
}

export function paragraphPrefix(source: LoomNode): string {
  const block = source.content[0];
  return namespace(source).paragraphBreak === true && block && isTextBlock(block) && block.text.startsWith("\n\n")
    ? "\n\n" : "";
}

export function takeText(source: LoomNode): string {
  if (source.meta?.excluded) return "";
  const text = source.content.filter(isTextBlock).map(block => block.text).join("");
  return text.slice(paragraphPrefix(source).length);
}

function select<T extends object>(source: T, keys: (keyof T)[]): Partial<T> {
  const result: Partial<T> = {};
  for (const key of keys) {
    if (Object.hasOwn(source, key) && source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

// Never accept storage object references, generation history or vault paths.
export function takeFields(node: StoryNode, translate: (id: string) => string): Partial<StoryNode> {
  const values = select(node, [
    "model", "instruction", "updatedAt", "attribution", "rewrittenSpans", "human",
    "mergeInstruction", "role", "chapterBreakId", "madeAt", "editedByUser"
  ]);
  if (node.coveredExtent) {
    values.coveredExtent = {
      fromPartId: translate(node.coveredExtent.fromPartId),
      toPartId: translate(node.coveredExtent.toPartId)
    };
  }
  return values;
}

export function storyFields(story: Story, translate: (id: string) => string): Partial<Story> {
  const values = select(story, [
    "origin", "authorsNote", "authorsNoteDepth", "authorBrief", "advisorDescriptions",
    "phraseBias", "bannedStrings", "firstChapterTitle", "factsBudgetTokens"
  ]);
  values.chapterBreaks = (story.chapterBreaks ?? []).map(item => ({
    ...item, parentPartId: translate(item.parentPartId)
  }));
  values.recentNodeIds = (story.recentNodeIds ?? []).map(translate);
  values.facts = (story.facts ?? []).map(fact => ({
    ...fact,
    ...(fact.sourcePartId === undefined ? {} : { sourcePartId: translate(fact.sourcePartId) }),
    states: fact.states.map(state => state.anchorPartId === undefined ? state :
      { ...state, anchorPartId: translate(state.anchorPartId) })
  }));
  return values;
}

interface Occurrence {
  local: string;
  source: LoomNode;
  text: string;
  parent: Occurrence | null;
  children: Occurrence[];
  onPath: boolean;
  depth: number;
}

// A take has one parent. Materialize a distinct take for each primary route.
// Bound growth during enqueue, before a small DAG can expand exponentially.
export function routes(tree: Tree, storyId: string) {
  const children = new Map<string, Set<string>>();
  for (const edge of tree.edges) {
    if (edge.type !== "continuation") continue;
    const primary = edge.sources.filter(item => (item.role ?? "primary") === "primary");
    for (const { nodeId } of primary.length ? primary : [edge.sources[0]!]) {
      const targets = children.get(nodeId) ?? new Set<string>();
      children.set(nodeId, targets.add(edge.targetNodeId));
    }
  }
  const occurrences: Occurrence[] = [];
  const first = new Map<string, Occurrence>();
  const root = tree.rootNodeIds[0]!;
  const synthetic = namespace(tree).syntheticRoot === root && tree.rootNodeIds.length === 1
    && tree.currentNodeId !== root && tree.nodes[root]!.content.length === 1
    && tree.nodes[root]!.content[0]!.text === "";
  const roots = synthetic ? Array.from(children.get(root) ?? []) : tree.rootNodeIds.slice();
  let bytes = 0;
  let selected: Occurrence | undefined;
  function enqueue(id: string, parent: Occurrence | null) {
    const source = tree.nodes[id]!;
    const existing = first.get(id);
    const text = existing?.text ?? takeText(source);
    bytes += Buffer.byteLength(text) + (existing ? Buffer.byteLength(JSON.stringify(source)) : 0);
    if (occurrences.length >= MAX_STORY_COLLECTION_ITEMS || bytes > MAX_IMPORT_BYTES) {
      throw new ServiceError(413, "Open Loom routes exceed the story import limit.");
    }
    const depth = parent ? parent.depth + 1 : 0;
    const onPath = (parent?.onPath ?? true) && (!tree.currentPath || tree.currentPath[depth] === id);
    const local = sha256(storyId + ":" + occurrences.length);
    const entry = { local, source, text, parent, children: [], onPath, depth };
    if (id === tree.currentNodeId && onPath && !selected) selected = entry;
    occurrences.push(entry);
    parent?.children.push(entry);
    if (!existing) first.set(id, entry);
  }
  for (const id of roots) enqueue(id, null);
  for (const entry of occurrences) {
    for (const id of children.get(entry.source.id) ?? []) enqueue(id, entry);
  }
  if (first.size + Number(synthetic) !== Object.keys(tree.nodes).length) {
    throw new ServiceError(400, "A continuation is unreachable.");
  }
  const translate = (id: string) => {
    const entry = first.get(id);
    if (!entry) throw new ServiceError(400, "Invalid 1667 take reference.");
    return entry.local;
  };
  return { occurrences, first, selected: selected as Occurrence | undefined, translate };
}

export function contextFacts(
  tree: Tree, story: Pick<Story, "id" | "createdAt">, occurrences: ReturnType<typeof routes>["occurrences"], notices: Set<string>
) {
  const entries = namespace(tree).contextEntries;
  const converted = new Map<number, Story["facts"][number]>();
  if (!Array.isArray(entries) || fields(namespace(tree).story).facts !== undefined) return converted;
  for (const [index, raw] of entries.slice(0, MAX_FACTS).entries()) {
    const { text, startNodeId, stopNodeIds = [] } = fields(raw);
    if (typeof text !== "string" || !text.trim() || typeof startNodeId !== "string" ||
        !Array.isArray(stopNodeIds)) {
      notices.add("An unsupported context entry remains in the Open Loom source.");
      continue;
    }
    const stops = new Set(stopNodeIds);
    const id = sha256(story.id + ":context:" + index);
    const createdAt = story.createdAt;
    const dates = { createdAt, updatedAt: createdAt };
    const states: Story["facts"][number]["states"] = [];
    const applies = new Set<string>();
    for (const { local, source, parent } of occurrences) {
      const common = () => ({ id: sha256(id + local), anchorPartId: local, ...dates });
      if (source.id === startNodeId) {
        states.push({ ...common(), text });
        applies.add(local);
      } else if (parent && applies.has(parent.local)) {
        if (stops.has(source.id)) states.push({ ...common(), ends: true });
        else applies.add(local);
      }
      if (states.length > MAX_FACT_STATES) break;
    }
    if (states.length && states.length <= MAX_FACT_STATES) {
      converted.set(index, { id, states, ...dates, activation: "always", keys: [], tag: null });
    } else notices.add("An unsupported context entry remains in the Open Loom source.");
  }
  if (entries.length > MAX_FACTS) notices.add("Additional context entries remain in the Open Loom source.");
  return converted;
}
