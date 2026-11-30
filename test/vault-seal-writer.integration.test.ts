import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  createKeyslot,
  encodeKeyslot,
  isSealed,
  keyslotWithState,
  sealVersion,
  VAULT_SEAL_VERSION_BOUND
} from "../shared/vault-cipher.js";
import { publishDataDirectoryOwnerMarker } from "../server/data-directory-format.js";
import { DataDirectoryLock } from "../server/data-directory-lock.js";
import { StoryObjectStore } from "../server/story-objects.js";
import { readUnsealedFile } from "../server/vault-file-read.js";
import { registerVaultKey } from "../server/vault-key-registry.js";
import { encryptVault, VAULT_KEYSLOT_FILE } from "../server/vault-lifecycle.js";

/**
 * The writer half of the vault seal location binding. `StoryObjectStore`
 * publishes an object by writing a temporary name in the object's own shard
 * directory and linking that file into place, so these tests hold the writer
 * to the object's own name: a seal taken under the temporary name would read
 * back without complaint and protect nothing.
 */

const PASSWORD = "correct horse battery staple";
const IMAGE_BYTES = Buffer.from("prose bytes that must not be relocatable");

test("the object store seals an object under the object's own name", async (t) => {
  const { store } = await vaultWithStore(t, "1667-seal-writer-object-");
  const hash = await store.storeImage(IMAGE_BYTES);
  await store.flush();

  const stored = await readFile(store.objectPath("images", hash));

  assert.ok(isSealed(stored), "the object is sealed on disk");
  assert.equal(sealVersion(stored), VAULT_SEAL_VERSION_BOUND);
  assert.ok((await store.readImage(hash)).equals(IMAGE_BYTES), "and it reads back");
});

test("a written object does not open under another object's name", async (t) => {
  const { store } = await vaultWithStore(t, "1667-seal-writer-relocate-");
  const secret = await store.storeImage(IMAGE_BYTES);
  const decoy = await store.storeImage(Buffer.from("a different object entirely"));
  await store.flush();
  const secretBytes = await readFile(store.objectPath("images", secret));

  // The attack the binding exists to refuse: one object's ciphertext moved
  // onto a name that a later read reaches.
  await writeFile(store.objectPath("images", decoy), secretBytes);

  await assert.rejects(() => store.readImage(decoy));
});

test("a written object opens at a second story that links the same bytes", async (t) => {
  const { root, store } = await vaultWithStore(t, "1667-seal-writer-reuse-");
  const hash = await store.storeImage(IMAGE_BYTES);
  await store.flush();
  const source = store.objectPath("images", hash);
  const reused = path.join(
    root,
    "stories",
    "story-b",
    "images",
    hash.slice(0, 2),
    `${hash}.bin`
  );
  await mkdir(path.dirname(reused), { recursive: true });

  // Cross-story reuse is one inode under several story paths. The binding
  // holds the object's kind and hash and no part of the story, so the one
  // ciphertext has to authenticate at both names.
  await link(source, reused);

  assert.ok((await readUnsealedFile(reused)).equals(IMAGE_BYTES));
  assert.ok((await readUnsealedFile(source)).equals(IMAGE_BYTES));
});

test("encrypt refuses a hard-link group that cannot share one binding", async (t) => {
  const root = await newVault(t, "1667-seal-writer-group-");
  const text = "two names, two bindings, one inode";
  const object = await objectFile(root, "story-a", text);
  await writeFile(object, text);
  const alien = await objectFile(root, "story-a", "an entirely different object");

  // A hard link 1667 never creates: one inode under two object names whose
  // hashes differ, so no single seal could open at both. `encrypt` has to say
  // so rather than publish a ciphertext that one of the names cannot read.
  await link(object, alien);
  await writeFile(
    path.join(root, VAULT_KEYSLOT_FILE),
    encodeKeyslot(keyslotWithState(await createKeyslot(PASSWORD, randomBytes(32)), "sealing")),
    { mode: 0o600 }
  );
  await publishDataDirectoryOwnerMarker(root, 5);

  await assert.rejects(
    () => encryptVault({ dataDirectory: root, password: PASSWORD }),
    /cannot share one seal binding/
  );
});

async function objectFile(root: string, storyId: string, content: string): Promise<string> {
  const hash = createHash("sha256").update(content, "utf8").digest("hex");
  const file = path.join(root, "stories", storyId, "chunks", hash.slice(0, 2), `${hash}.txt`);
  await mkdir(path.dirname(file), { recursive: true });
  return file;
}

async function vaultWithStore(
  t: TestContext,
  prefix: string
): Promise<{ readonly root: string; readonly store: StoryObjectStore }> {
  const root = await newVault(t, prefix);
  const registration = registerVaultKey(root, randomBytes(32));
  t.after(() => registration.clear());
  const bundle = path.join(root, "stories", "story-a");
  await mkdir(bundle, { recursive: true });
  const store = new StoryObjectStore(bundle);
  await store.init();
  return { root, store };
}

async function newVault(t: TestContext, prefix: string): Promise<string> {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(async () => await rm(dataDirectory, { recursive: true, force: true }));
  const initializer = new DataDirectoryLock(dataDirectory);
  await initializer.acquire();
  await initializer.release();
  return dataDirectory;
}
