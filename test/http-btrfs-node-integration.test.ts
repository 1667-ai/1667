import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, open, rename } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { localFactProposalProject } from "../host/fact-proposal-preference.js";
import { readHttpDataDirectoryIdentity } from "../server/data-directory-id.js";
import {
  readBtrfsIdentity
} from "../server/http-btrfs-identity-node.js";
import {
  retainedDirectoryOpenFlags
} from "../server/retained-directory-authority.js";

const execFileAsync = promisify(execFile);
const btrfsRoot = process.env.AI_1667_BTRFS_TEST_ROOT;

test("Node Btrfs identity stays on a retained directory after replacement", {
  skip: btrfsRoot === undefined
}, async () => {
  if (btrfsRoot === undefined) return;
  await mkdir(btrfsRoot, { recursive: true });
  const selected = path.join(btrfsRoot, "selected");
  const replacement = path.join(btrfsRoot, "replacement");
  const detached = path.join(btrfsRoot, "detached");
  const machine = path.join(btrfsRoot, "machine");
  await mkdir(machine, { mode: 0o700 });
  await createSubvolume(selected);
  await chmod(selected, 0o700);
  const before = await readHttpDataDirectoryIdentity(selected, machine);
  const localProject = await localFactProposalProject(selected);
  await execFileAsync("btrfs", ["subvolume", "snapshot", selected, replacement]);
  const retained = await open(selected, retainedDirectoryOpenFlags());
  try {
    await rename(selected, detached);
    await rename(replacement, selected);
    const after = await readHttpDataDirectoryIdentity(selected, machine);
    assert.equal(after.dataDirectoryId, before.dataDirectoryId);
    assert.notEqual(after.dataDirectoryPreferenceId, before.dataDirectoryPreferenceId);
    assert.notEqual(await localFactProposalProject(selected), localProject);
    const [observed, detachedIdentity, replacementIdentity] =
      await Promise.all([
        readBtrfsIdentity(retained.fd, selected),
        identityAt(detached),
        identityAt(selected)
      ]);
    assert.deepEqual(observed, detachedIdentity);
    assert.notEqual(observed.rootId, replacementIdentity.rootId);
  } finally {
    await retained.close();
  }
});

async function createSubvolume(directory: string): Promise<void> {
  await execFileAsync("btrfs", ["subvolume", "create", directory]);
}

async function identityAt(directory: string): Promise<{
  readonly fileSystemId: string;
  readonly rootId: string;
}> {
  const handle = await open(directory, retainedDirectoryOpenFlags());
  try {
    return await readBtrfsIdentity(handle.fd, directory);
  } finally {
    await handle.close();
  }
}
