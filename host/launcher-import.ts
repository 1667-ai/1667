import path from "node:path";
import { openLoomTrees } from "../shared/openloom-files.js";
import { readImportBytes } from "../server/import-file.js";
import type { StoryPayload } from "../shared/types.js";

export interface StoryImportResult {
  readonly file: string;
  readonly title: string;
  readonly partsCount: number;
  readonly factsCount: number | null;
  readonly id: string;
  /** Null means the source format has no fidelity report (Markdown). */
  readonly fidelity: readonly string[] | null;
}

export interface StoryImportApi {
  importSillyTavern(jsonl: string): Promise<StoryTransferResult>;
  importMarkdown(markdown: string, defaultTitle?: string): Promise<StoryPayload>;
  importNovelAI(storyContainerJson: string): Promise<StoryTransferResult>;
  importOpenLoom(text: string): Promise<StoryTransferResult>;
  importScenario(jsonText: string): Promise<StoryTransferResult>;
}

export interface StoryTransferResult {
  readonly payload: StoryPayload;
  readonly fidelity: readonly string[];
}

/** Read and import one story hand-off file. The caller chooses presentation. */
export async function* importStoryFile(
  api: StoryImportApi,
  file: string
): AsyncGenerator<StoryImportResult> {
  const content = await readImportText(file);
  const lowerFile = file.toLowerCase();
  if (lowerFile.endsWith(".openloom")) {
    for await (const tree of openLoomTrees(content)) {
      const result = await api.importOpenLoom(tree);
      yield importedResult(file, result.payload, result.fidelity);
    }
    return;
  }
  const isStory = lowerFile.endsWith(".story");
  const isScenario = lowerFile.endsWith(".scenario");
  const isMarkdown = !isStory && !isScenario && (lowerFile.endsWith(".md")
    || (!lowerFile.endsWith(".jsonl") && content.trimStart().startsWith("#")));

  if (isStory) {
    const result = await api.importNovelAI(content);
    yield importedResult(file, result.payload, result.fidelity);
    return;
  }
  if (isScenario) {
    const result = await api.importScenario(content);
    yield importedResult(file, result.payload, result.fidelity);
    return;
  }
  if (isMarkdown) {
    const payload = await api.importMarkdown(
      content,
      path.basename(file, path.extname(file))
    );
    yield importedResult(file, payload, null, null);
    return;
  }
  const result = await api.importSillyTavern(content);
  yield importedResult(file, result.payload, result.fidelity, null);
}

export async function readImportText(file: string): Promise<string> {
  return new TextDecoder("utf-8", { fatal: file.toLowerCase().endsWith(".openloom") }).decode(await readImportBytes(file));
}

function importedResult(
  file: string,
  payload: StoryPayload,
  fidelity: readonly string[] | null,
  factsCount: number | null = payload.facts.length
): StoryImportResult {
  return {
    file,
    title: payload.title,
    partsCount: payload.nodes.length,
    factsCount,
    id: payload.id,
    fidelity
  };
}
