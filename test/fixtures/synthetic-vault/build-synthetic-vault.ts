// Builds the synthetic 1667 project from the committed corpus.
//
//   npm run fixture:synthetic-vault -- --data <new directory> [--small]
//     [--seal --passphrase-file <file>] [--report <file>] [--corpus <directory>]
//
// Generated stories go through the story reducers in one aggregate change
// each, the same seam the starter vault uses. Edge cases go through the
// StoryService commands one by one (build-edge-stories.ts), so the report
// shows which ones the product accepts. The full build takes about 17
// minutes. `--small` builds only the edge-case stories, at the small scale
// (see build-edge-stories.ts), in seconds.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { runVaultEncrypt } from "../../../cli/src/vault-cli.js";
import { createChapterBreak, renameFirstChapter } from "../../../server/chapter-breaks.js";
import { initializeProject } from "../../../server/project-discovery.js";
import { sha256 } from "../../../server/story-format.js";
import { commitTake, createEditedTake, switchLine } from "../../../server/story-nodes.js";
import { StoryService } from "../../../server/story-service.js";
import { putStoryTag } from "../../../server/story-tags.js";
import type { Story, TagStatus } from "../../../shared/types.js";
import { buildEdgeStories, FULL_EDGE_SCALE, SMALL_EDGE_SCALE, type EdgeReport } from "./build-edge-stories.js";
import { derivedId, seededRandom } from "./synthetic-ids.js";

interface CorpusNode {
  key: string; parent: string | null; text: string; kind: string;
  chapter?: number; instruction?: string; of?: string;
}
interface CorpusFact { name: string; tag: string; keys: string[]; text: string }
interface Corpus {
  id: string; title: string;
  spec: { language?: string };
  bible: { facts: CorpusFact[]; characters: { name: string }[] };
  firstChapterTitle: string | null;
  chapters: { afterKey: string; title: string }[];
  nodes: CorpusNode[];
  branches: { keys: string[]; label: string; level: number; stateChange: { factName: string; text: string } | null }[];
  mainEnd: string | null;
  tavern: null | { names: { user: string; char: string }; turns: { speaker: string; text: string; swipes: string[] }[] };
}

const DEFAULT_CORPUS = path.join(path.dirname(fileURLToPath(import.meta.url)), "corpus");
const POOL_LIMIT = 20_000;
const MODELS = ["claude-haiku-5-5", "gemma-4-31b-it-q8_0", "glm-5.1", "kimi-k3", "deepseek-v4-flash", "llama-4-scout"];
const INSTRUCTIONS = [
  "Slow down here. More dialogue.", "Make it rain.", "Shorter, please.", "End the scene.",
  "Describe the room before anyone speaks.", "Keep the tone light.", "Someone should lie here.",
  "Cut to the next morning.", "More tension, fewer adjectives.", "Let the quiet character talk."
];
const BRANCH_STATUSES: TagStatus[] = ["Alt", "Alt", "Draft", "Discarded", "", "Summary"];

/** Minutes since the story began, by node: a plausible writing timeline. */
function timeline(corpus: Corpus, random: () => number): Map<string, number> {
  const minutes = new Map<string, number>();
  let clock = 0;
  let sinceBreak = 0;
  for (const node of corpus.nodes) {
    const parent = node.parent === null ? undefined : minutes.get(node.parent);
    const original = node.of === undefined ? undefined : minutes.get(node.of);
    if (node.kind === "main") {
      sinceBreak += 1;
      clock += sinceBreak > 15 + random() * 30 ? (sinceBreak = 0, 1440 * (1 + random() * 9)) : 1 + random() * 40;
      minutes.set(node.key, clock);
    } else if (original !== undefined) {
      minutes.set(node.key, original + 1 + random() * (node.kind === "edit" ? 60 : 10));
    } else if (parent !== undefined && node.instruction !== undefined && node.instruction !== "") {
      minutes.set(node.key, parent + 1440 * (1 + random() * 60));
    } else {
      minutes.set(node.key, (parent ?? clock) + 1 + random() * 30);
    }
  }
  return minutes;
}

function buildGenerated(fresh: Story, corpus: Corpus): { tags: number; skipped: string[] } {
  const random = seededRandom(corpus.id);
  const id = (key: string) => derivedId(corpus.id, "part", key);
  const start = Date.UTC(2025, 0, 1) + Math.floor(random() * 500) * 86_400_000;
  const minutes = timeline(corpus, random);
  const storyModels = [0, 1, 2].map(() => MODELS[Math.floor(random() * MODELS.length)]!);
  const skipped: string[] = [];

  for (const node of corpus.nodes) {
    const committedAt = new Date(start + Math.round(minutes.get(node.key)! * 60_000)).toISOString();
    if (node.kind === "edit") {
      const source = fresh.nodes.find((candidate) => candidate.id === id(node.of!))!;
      createEditedTake(fresh, source.id, sha256(source.text), source.instruction, node.text, id(node.key));
      fresh.nodes.at(-1)!.createdAt = committedAt;
      continue;
    }
    const human = node.kind === "main" ? random() < 0.07 : node.kind === "fork" && node.instruction ? random() < 0.15 : false;
    const instruction = node.instruction
      ?? (random() < 0.08 ? INSTRUCTIONS[Math.floor(random() * INSTRUCTIONS.length)]! : "");
    commitTake(fresh, {
      parentId: node.parent === null ? null : id(node.parent),
      appendTo: null,
      expectedTextHash: null,
      instruction: random() < 0.003 ? `${instruction} ${"Remember the whole history of the family. ".repeat(40)}` : instruction,
      text: node.text.trimEnd(),
      model: human ? "human" : storyModels[Math.min(2, Math.floor((node.chapter ?? 0) / 20))]!,
      genId: human ? null : derivedId(corpus.id, "generation", node.key),
      nodeId: id(node.key),
      committedAt
    });
  }

  if (corpus.firstChapterTitle !== null) renameFirstChapter(fresh, corpus.firstChapterTitle);
  for (const chapter of corpus.chapters) {
    createChapterBreak(fresh, id(chapter.afterKey), chapter.title, derivedId(corpus.id, "chapter", chapter.afterKey));
  }
  // Some long branches carry their own chapter break, as writers do.
  for (const branch of corpus.branches) {
    if (branch.keys.length >= 24 && random() < 0.25) {
      const seam = branch.keys[Math.floor(branch.keys.length / 2)]!;
      createChapterBreak(fresh, id(seam), "Interlude", derivedId(corpus.id, "chapter", seam));
    }
  }
  if (corpus.mainEnd !== null) switchLine(fresh, id(corpus.mainEnd));

  let tags = 0;
  const tag = (key: string, name: string, status: TagStatus) => {
    try {
      putStoryTag(fresh, id(key), name.trim().slice(0, 80) || "Untitled branch", status);
      tags += 1;
    } catch (error) {
      skipped.push(`tag ${key}: ${(error as Error).message}`);
    }
  };
  if (corpus.mainEnd !== null) tag(corpus.mainEnd, "Main line", "Canon");
  for (const branch of corpus.branches) {
    if (random() < 0.6) tag(branch.keys.at(-1)!, branch.label, BRANCH_STATUSES[Math.floor(random() * BRANCH_STATUSES.length)]!);
  }

  return { tags, skipped };
}

/** Facts and Fact States need the successor story schema, which only the
 *  StoryService commands write: `stories.mutate` saves the predecessor schema.
 *  They go through those commands, as a writer's own Facts would. */
async function addFacts(service: StoryService, storyId: string, corpus: Corpus, skipped: string[]): Promise<{ facts: number; states: number }> {
  const facts = (corpus.bible.facts ?? []).slice(0, 128).map((fact, index) => ({
    name: fact.name,
    tag: fact.tag.slice(0, 48),
    text: fact.text,
    keys: fact.keys.map((key) => key.normalize("NFC").trim()).filter((key) => key.length > 0)
      .slice(0, 32).map((key) => [...key].slice(0, 64).join("")),
    activation: index % 9 === 0 ? "always" as const : "keyed" as const,
    priority: (["normal", "normal", "high", "low"] as const)[index % 4]
  }));
  const factId = (index: number) => derivedId(corpus.id, "fact", String(index));
  if (facts.length > 0) {
    try {
      await service.createFact(storyId, { facts }, factId);
    } catch (error) {
      skipped.push(`facts: ${(error as Error).message}`);
      return { facts: 0, states: 0 };
    }
  }
  let states = 0;
  for (const branch of corpus.branches) {
    if (branch.stateChange === null) continue;
    const wanted = branch.stateChange.factName.toLowerCase();
    const index = facts.findIndex((fact) => fact.name.toLowerCase() === wanted);
    if (index < 0) continue;
    try {
      await service.createFactState(storyId, factId(index),
        { text: branch.stateChange.text, anchorPartId: derivedId(corpus.id, "part", branch.keys[0]!) },
        derivedId(corpus.id, "fact-state", branch.keys[0]!));
      states += 1;
    } catch (error) {
      skipped.push(`fact state ${branch.keys[0]}: ${(error as Error).message}`);
    }
  }
  return { facts: facts.length, states };
}

function tavernJsonl(corpus: Corpus): string {
  const { names, turns } = corpus.tavern!;
  const start = Date.UTC(2026, 2, 3, 20, 15);
  const lines: object[] = [{ user_name: names.user, character_name: names.char, create_date: "2026-03-03@20h15m", chat_metadata: {} }];
  turns.forEach((turn, index) => {
    const isUser = turn.speaker === "user";
    const mes = turn.text;
    const swipes = isUser || turn.swipes.length === 0 ? undefined : [mes, ...turn.swipes];
    lines.push({
      name: isUser ? names.user : names.char, is_user: isUser, is_system: false,
      send_date: new Date(start + index * 95_000).toISOString(), mes,
      ...(swipes === undefined ? {} : { swipes, swipe_id: 0 })
    });
  });
  return lines.map((line) => JSON.stringify(line)).join("\n");
}

async function readCorpus(directory: string): Promise<Corpus[]> {
  const files = (await readdir(directory)).filter((name) => name.endsWith(".json.gz")).sort();
  if (files.length === 0) throw new Error(`no *.json.gz corpus files in ${directory}`);
  return await Promise.all(files.map(async (file) =>
    JSON.parse(gunzipSync(await readFile(path.join(directory, file))).toString("utf8")) as Corpus));
}

/** Main-line prose the edge cases reuse, so their text reads like a story. */
function textPool(corpora: readonly Corpus[]): string[] {
  const pool: string[] = [];
  for (const corpus of corpora) {
    if (corpus.tavern !== null) continue;
    for (const node of corpus.nodes) if (node.kind === "main" && pool.length < POOL_LIMIT) pool.push(node.text);
  }
  return pool;
}

async function buildGeneratedStory(service: StoryService, corpus: Corpus): Promise<Record<string, unknown>> {
  const started = Date.now();
  const storyId = derivedId(corpus.id, "story");
  try {
    if (corpus.tavern !== null) {
      const imported = await service.importSillyTavernWithReport(tavernJsonl(corpus), { storyId });
      return { id: corpus.id, storyId, title: imported.payload.title, parts: imported.payload.nodes.length, via: "SillyTavern import", ms: Date.now() - started };
    }
    await service.createStory(corpus.title, storyId);
    let result!: ReturnType<typeof buildGenerated>;
    await service.stories.mutate(storyId, (fresh) => { result = buildGenerated(fresh, corpus); });
    const structureMs = Date.now() - started;
    const lore = await addFacts(service, storyId, corpus, result.skipped);
    const commands = lore.facts > 0 ? 1 + lore.states : 0;
    return {
      id: corpus.id, storyId, title: corpus.title, parts: corpus.nodes.length, ...result, ...lore, structureMs,
      msPerCommand: commands === 0 ? null : Math.round((Date.now() - started - structureMs) / commands), ms: Date.now() - started
    };
  } catch (error) {
    return { id: corpus.id, storyId, title: corpus.title, error: (error as Error).message, ms: Date.now() - started };
  }
}

/** A new or empty directory only: derived ids would collide with an earlier build. */
async function requireEmptyDirectory(directory: string): Promise<void> {
  const entries = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (entries.length > 0) throw new Error(`--data must name a new or empty directory: ${directory}`);
  await mkdir(directory, { recursive: true });
}

const USAGE = "usage: build-synthetic-vault.ts --data <new directory> [--small] "
  + "[--seal --passphrase-file <file>] [--report <file>] [--corpus <directory>]";
const { values: options } = parseArgs({
  options: {
    data: { type: "string" },
    corpus: { type: "string" },
    report: { type: "string" },
    small: { type: "boolean", default: false },
    seal: { type: "boolean", default: false },
    "passphrase-file": { type: "string" },
    help: { type: "boolean", short: "h", default: false }
  },
  strict: true
});
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}
function usageError(message: string): never {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}
if (options.data === undefined) usageError("--data is required");
if (options.seal !== (options["passphrase-file"] !== undefined)) usageError("--seal and --passphrase-file go together");

const root = path.resolve(options.data);
const began = Date.now();
await requireEmptyDirectory(root);
const project = await initializeProject(root);
const corpora = await readCorpus(path.resolve(options.corpus ?? DEFAULT_CORPUS));
const service = StoryService.withoutDiagnostics({ dataDir: project.directory });
await service.init();
const report: { stories: Record<string, unknown>[]; edges: EdgeReport[] } = { stories: [], edges: [] };
try {
  if (!options.small) {
    for (const corpus of corpora) {
      report.stories.push(await buildGeneratedStory(service, corpus));
      console.log(JSON.stringify(report.stories.at(-1)));
    }
  }
  report.edges = await buildEdgeStories(service, textPool(corpora), options.small ? SMALL_EDGE_SCALE : FULL_EDGE_SCALE);
} finally {
  await service.dispose();
  if (options.report !== undefined) await writeFile(options.report, JSON.stringify(report, null, 2));
}
const rejected = report.edges.filter((edge) => !edge.ok).length;
console.log(`edge cases: ${report.edges.length - rejected} accepted, ${rejected} rejected`);
if (options.seal) await runVaultEncrypt(["--data", root, "--passphrase-file", options["passphrase-file"]!]);
console.log(`built ${root} in ${Math.round((Date.now() - began) / 1000)} s`);
const failed = report.stories.filter((story) => story.error !== undefined);
if (failed.length > 0) {
  console.error(`${failed.length} generated ${failed.length === 1 ? "story" : "stories"} failed`);
  process.exitCode = 1;
}
