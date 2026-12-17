import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FactProposalPreference } from "../client/fact-proposal-preference.js";
import { resolveMachineTierRoot, resolveMachineTierRootPath } from "../server/machine-tier.js";
import { writeDurableAtomic } from "../server/story-lifecycle.js";

/** Web sessions use temporary ports. Both local clients use the project
 * root as their identity, independent of the web server's address. */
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
