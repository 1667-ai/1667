import type { ContinuationPlan, ContinuationPromptEntry } from "../shared/continuation-plan.js";
import type { TakeMerge, TakePair } from "../shared/take-merge.js";
import type { Story, StoryNode } from "../shared/types.js";
import { ServiceError } from "./errors.js";
import { requireRecord, requireString } from "./validation.js";

export function parseTakePair(value: unknown): TakePair {
  const input = requireRecord(value, "take pair");
  const takeA = requireString(input.takeA, "takeA");
  const takeB = requireString(input.takeB, "takeB");
  if (takeA === takeB) throw new ServiceError(400, "Choose two different takes.");
  return { takeA, takeB };
}

export function parseTakeMerge(value: unknown): TakeMerge {
  const { mode } = requireRecord(value, "merge");
  if (mode !== "merge" && mode !== "synthesize") throw new ServiceError(400, "Invalid take merge mode.");
  return { ...parseTakePair(value), mode };
}

export async function loadTakePair(
  stories: { hydratePath(story: Story, nodeId: string): Promise<void> },
  story: Story,
  pair: TakePair
): Promise<[StoryNode, StoryNode]> {
  const a = story.nodes.find((node) => node.id === pair.takeA);
  const b = story.nodes.find((node) => node.id === pair.takeB);
  if (!a || !b || a.role || b.role || a.parentId !== b.parentId) {
    throw new ServiceError(400, "Choose two sibling prose takes.");
  }
  await stories.hydratePath(story, a.id);
  await stories.hydratePath(story, b.id);
  if (!a.text.trim() || !b.text.trim()) throw new ServiceError(400, "Both takes must contain text.");
  return [a, b];
}

export function mergeDirection(mode: TakeMerge["mode"], instruction: string): string {
  const task = mode === "merge"
    ? "Merge the two takes into a single passage. Follow the writer's instruction precisely.\n" + instruction
    : "Synthesize a new passage. Find the strongest idea in each take and let those ideas interact to produce a fresh outcome. Avoid simply sequencing or splicing the two takes.";
  return [
    "Take A and Take B are alternative drafts at the same point in the story. Treat both as source material.",
    "Replace both drafts. Begin at their shared starting point, preserving continuity, point of view and tense.",
    task,
    "Return only the new story prose."
  ].join("\n");
}

// Keep these turns outside chapter substitution. They represent two alternatives
// at the same seam. The ordinary source pairs let both the completed and stopped
// Generation Records reference the exact revisions without copying prose.
export function mergeSources(takes: readonly StoryNode[]) {
  const sources: ContinuationPromptEntry[] = [];
  const required: string[] = [];
  for (const [index, take] of takes.entries()) {
    const label = index === 0 ? "Take A (first alternative draft)" : "Take B (alternative to A at the same starting point)";
    for (const role of ["user", "assistant"] as const) {
      const text = role === "user" ? label : take.text;
      required.push(text);
      sources.push({
        category: "recent",
        partId: take.id,
        turn: {
          role,
          blocks: [{ stability: "stable", kind: "source", text, boundaryAfter: "none" }]
        }
      });
    }
  }
  return {
    required,
    addTo(plan: ContinuationPlan): ContinuationPlan {
      const entries = [...plan.entries.slice(0, -1), ...sources, plan.entries.at(-1)!];
      return { ...plan, entries, prompt: { ...plan.prompt, turns: entries.map(({ turn }) => turn) } };
    }
  };
}
