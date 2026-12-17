import { createHash } from "node:crypto";
import { mkdir, open, readFile, realpath, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import type { FactProposalPreference } from "../client/fact-proposal-preference.js";
import { BTRFS_SUPER_MAGIC, readBtrfsIdentity } from "../server/http-btrfs-identity.js";
import { resolveMachineTierRoot, resolveMachineTierRootPath } from "../server/machine-tier.js";
import { retainedDirectoryOpenFlags } from "../server/retained-directory-authority.js";
import { writeDurableAtomic } from "../server/story-lifecycle.js";

/** Resolve links once at open. A replacement at the same path must not
 * inherit a paid opt-in, even when it contains the same story IDs. */
export async function localFactProposalProject(directory: string): Promise<string> {
  const resolved = await realpath(directory);
  const info = await stat(resolved, { bigint: true });
  const identity = ["local", resolved, String(info.ino), String(info.birthtimeNs)];
  if (process.platform === "linux" && (await statfs(resolved, { bigint: true })).type === BTRFS_SUPER_MAGIC) {
    const handle = await open(resolved, retainedDirectoryOpenFlags());
    try {
      const { fileSystemId, rootId } = await readBtrfsIdentity(handle.fd, resolved);
      identity.push(fileSystemId, rootId);
    } finally {
      await handle.close();
    }
  }
  return identity.join("\0");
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
