import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { FactProposalPreference } from "../client/fact-proposal-preference.js";
import { resolveMachineTierRoot, resolveMachineTierRootPath } from "../server/machine-tier.js";
import { PROJECT_DIRECTORY_NAME } from "../server/project-layout.js";
import { writeDurableAtomic } from "../server/story-lifecycle.js";

/** Keep the existing root key for ordinary projects. Resolve links once
 * when opening the project, before either client reads the switch. */
export async function localFactProposalProject(directory: string): Promise<string> {
  const resolved = await realpath(directory);
  return basename(resolved) === PROJECT_DIRECTORY_NAME ? dirname(resolved) : "directory:" + resolved;
}

export function factProposalPreference(project: string, override?: string): FactProposalPreference {
  return async (storyId, enabled) => {
    const key = createHash("sha256").update(project).update("\0").update(storyId).digest("hex");
    const root = enabled === undefined
      ? await resolveMachineTierRootPath({ override })
      : await resolveMachineTierRoot({ override });
    const directory = join(root, "fact-proposals");
    const file = join(directory, key);
    if (enabled !== undefined) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeDurableAtomic(file, enabled ? "on" : "off");
      return enabled;
    }
    try {
      return await readFile(file, "utf8") === "on";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  };
}
