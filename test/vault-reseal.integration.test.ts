import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  encodeKeyslot,
  keyslotWithState,
  parseKeyslot,
  sealVaultBytes,
  sealVersion,
  unsealKeyslot,
  VAULT_SEAL_VERSION_BOUND,
  VAULT_SEAL_VERSION_UNBOUND
} from "../shared/vault-cipher.js";
import { readDataDirectoryFormat } from "../server/data-directory-format.js";
import { DataDirectoryLock } from "../server/data-directory-lock.js";
import { readUnsealedFile } from "../server/vault-file-read.js";
import { registerVaultKey } from "../server/vault-key-registry.js";
import { encryptVault, VAULT_KEYSLOT_FILE } from "../server/vault-lifecycle.js";
import { resealVault } from "../server/vault-reseal.js";
import { vaultSealBinding } from "../server/vault-seal-binding.js";

/**
 * The reseal pass closes the gap `encrypt` leaves open. `encrypt` keeps a file
 * that already authenticates, so a vault sealed by a build older than Seal
 * Version 2 holds version 1 on every object it already had, and only a new
 * object gets a binding. These tests drive the real pass over real sealed
 * vaults, because the property that matters is what the vault holds after the
 * pass, not which helper the pass called.
 */

const PASSWORD = "correct horse battery staple";

test("reseal raises a version-1 story object to version 2", async (t) => {
  const text = "reseal sentinel: the chapter sealed by an older build";
  const { root, object } = await sealedVaultWithVersionOneObject(t, "1667-reseal-raise-", text);
  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_UNBOUND);

  const report = await resealVault({ dataDirectory: root, password: PASSWORD });

  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_BOUND);
  assert.equal((await readUnsealedFile(object)).toString("utf8"), text);
  assert.equal(report.resealed, 1);
});

test("a resealed object no longer opens under another object's name", async (t) => {
  // The point of the whole pass: before it runs the ciphertext authenticates
  // anywhere, and afterwards it authenticates only at its own name.
  const text = "reseal relocation sentinel: the private chapter";
  const { root, object, key } = await sealedVaultWithVersionOneObject(
    t,
    "1667-reseal-relocate-",
    text
  );
  const decoy = await objectPath(root, "story-a", "chunks", "a harmless public note");
  await writeFile(decoy, sealVaultBytes(key, Buffer.from("a harmless public note")));

  await resealVault({ dataDirectory: root, password: PASSWORD });
  await writeFile(decoy, await readFile(object));

  await assert.rejects(readUnsealedFile(decoy), /authentication failed/);
});

test("reseal leaves a payload that takes no binding at version 1", async (t) => {
  // These files reach their names by a rename from a staging name, so a
  // binding would authenticate the staging name and then fail at the real one.
  const { root, ledger } = await sealedVaultWithVersionOneObject(
    t,
    "1667-reseal-unbound-",
    "reseal unbound sentinel: the manifest stays unbound"
  );

  const report = await resealVault({ dataDirectory: root, password: PASSWORD });

  assert.equal(vaultSealBinding(path.relative(root, ledger)), null);
  assert.equal(sealVersion(await readFile(ledger)), VAULT_SEAL_VERSION_UNBOUND);
  assert.ok(report.unchanged >= 1, "the unbound payloads are reported as unchanged");
});

test("reseal keeps one ciphertext readable at every story that links it", async (t) => {
  // Cross-story reuse is one inode under several story paths. The pass
  // publishes one new ciphertext at all of them, and the binding holds no part
  // of the story, so every name must still open it.
  const text = "reseal reuse sentinel: the shared paragraph";
  const { root, object } = await sealedVaultWithVersionOneObject(t, "1667-reseal-reuse-", text);
  const reused = await objectPath(root, "story-b", "chunks", text);
  await link(object, reused);

  await resealVault({ dataDirectory: root, password: PASSWORD });

  assert.equal(sealVersion(await readFile(reused)), VAULT_SEAL_VERSION_BOUND);
  assert.equal((await readUnsealedFile(object)).toString("utf8"), text);
  assert.equal((await readUnsealedFile(reused)).toString("utf8"), text);
  assert.equal((await stat(object)).ino, (await stat(reused)).ino);
});

test("a stopped reseal leaves every file readable and a second run finishes it", async (t) => {
  // The pass keeps no progress record, so this is the property that replaces
  // one: a Seal Version classifies each file on its own, and the pass only
  // ever writes ciphertext, so an interrupted run strands no plaintext.
  const first = "reseal resume sentinel: the first chapter";
  const second = "reseal resume sentinel: the second chapter";
  let one = "";
  let two = "";
  const { root, key } = await sealedVault(t, "1667-reseal-resume-", async (created) => {
    one = await objectPath(created, "story-a", "chunks", first);
    two = await objectPath(created, "story-a", "chunks", second);
    await writeFile(one, first);
    await writeFile(two, second);
  });
  await downgradeToVersionOne(key, one, first);
  await downgradeToVersionOne(key, two, second);

  await assert.rejects(
    resealVault({
      dataDirectory: root,
      password: PASSWORD,
      afterResealReplacement: async () => {
        throw new Error("simulated crash after the replacement");
      }
    }),
    /simulated crash after the replacement/
  );

  const versions = [sealVersion(await readFile(one)), sealVersion(await readFile(two))];
  assert.deepEqual(versions.slice().sort(), [
    VAULT_SEAL_VERSION_UNBOUND,
    VAULT_SEAL_VERSION_BOUND
  ], "the stopped run left one file raised and one still at version 1");
  assert.equal((await readUnsealedFile(one)).toString("utf8"), first);
  assert.equal((await readUnsealedFile(two)).toString("utf8"), second);

  const report = await resealVault({ dataDirectory: root, password: PASSWORD });

  assert.equal(sealVersion(await readFile(one)), VAULT_SEAL_VERSION_BOUND);
  assert.equal(sealVersion(await readFile(two)), VAULT_SEAL_VERSION_BOUND);
  assert.equal(report.resealed, 1, "the second run raised only what was left");
});

test("a second reseal over a finished vault changes nothing", async (t) => {
  const text = "reseal idempotence sentinel: already bound";
  const { root, object } = await sealedVaultWithVersionOneObject(t, "1667-reseal-again-", text);
  await resealVault({ dataDirectory: root, password: PASSWORD });
  const sealed = await readFile(object);

  const report = await resealVault({ dataDirectory: root, password: PASSWORD });

  assert.equal(report.resealed, 0);
  assert.deepEqual(await readFile(object), sealed, "the ciphertext is untouched");
});

test("reseal refuses a hard-link group that cannot share one binding", async (t) => {
  // One inode under two object names whose hashes differ. No single seal opens
  // at both, so publishing one would make a readable vault unreadable.
  const text = "reseal group sentinel: two names, two bindings";
  const { root, object } = await sealedVaultWithVersionOneObject(t, "1667-reseal-group-", text);
  const alien = await objectPath(root, "story-a", "chunks", "an entirely different object");
  await link(object, alien);

  await assert.rejects(
    resealVault({ dataDirectory: root, password: PASSWORD }),
    /cannot share one seal binding/
  );

  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_UNBOUND);
});

test("reseal refuses a bound seal at a path that takes no binding", async (t) => {
  // No build writes this file and none can read it, because opening it needs a
  // binding the path cannot supply. Skipping it would hide that silently.
  const text = "reseal unbindable sentinel: the misplaced object";
  let object = "";
  let plain = "";
  const { root, key } = await sealedVault(t, "1667-reseal-unbindable-", async (created) => {
    object = await objectPath(created, "story-a", "chunks", text);
    await writeFile(object, text);
    plain = path.join(created, "mutation-outbox", "record.json");
    await mkdir(path.dirname(plain), { recursive: true });
    await writeFile(plain, "a payload that takes no binding\n");
  });
  // A bound ciphertext moved onto a path that can never supply a binding.
  await writeFile(plain, sealBound(key, root, object, text));

  await assert.rejects(
    resealVault({ dataDirectory: root, password: PASSWORD }),
    /takes no Seal Binding, but the file holds Seal Version 2/
  );
});

test("reseal refuses a vault that is still sealing", async (t) => {
  // A vault mid-seal can hold plaintext payloads, and `encrypt` owns that
  // state. Resealing beside it would seal plaintext as though it were already
  // ciphertext.
  const text = "reseal state sentinel: the half-sealed vault";
  const { root, object } = await sealedVaultWithVersionOneObject(
    t,
    "1667-reseal-sealing-",
    text,
    "sealing"
  );


  await assert.rejects(
    resealVault({ dataDirectory: root, password: PASSWORD }),
    /requires a sealed vault/
  );

  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_UNBOUND);
});

test("reseal refuses a plaintext payload inside a sealed vault", async (t) => {
  const text = "reseal plaintext sentinel: the stray page";
  const { root } = await sealedVaultWithVersionOneObject(t, "1667-reseal-plaintext-", text);
  await writeFile(path.join(root, "stray.json"), "not sealed at all\n");

  await assert.rejects(
    resealVault({ dataDirectory: root, password: PASSWORD }),
    /a sealed vault holds no plaintext payload/
  );
});

test("reseal refuses a seal version this build cannot open and changes nothing", async (t) => {
  // The refusal happens before the pass touches a file, so a vault that a
  // newer build wrote stays exactly as it was.
  const text = "reseal newer sentinel: the untouched chapter";
  const { root, object } = await sealedVaultWithVersionOneObject(t, "1667-reseal-newer-", text);
  const newer = path.join(root, "newer.json");
  await writeFile(newer, withSealVersion(sealVaultBytes(randomBytes(32), Buffer.alloc(48, 0x61)), 9));

  await assert.rejects(
    resealVault({ dataDirectory: root, password: PASSWORD }),
    /needs a newer 1667/
  );

  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_UNBOUND);
  assert.equal(await readDataDirectoryFormat(root), 5);
});

test("reseal refuses a wrong Vault Password", async (t) => {
  const text = "reseal password sentinel: the guarded chapter";
  const { root, object } = await sealedVaultWithVersionOneObject(t, "1667-reseal-password-", text);

  await assert.rejects(resealVault({ dataDirectory: root, password: "not the password" }));

  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_UNBOUND);
});

function sealBound(key: Uint8Array, root: string, file: string, text: string): Buffer {
  const binding = vaultSealBinding(path.relative(root, file));
  assert.notEqual(binding, null, `${file} takes no seal binding`);
  return sealVaultBytes(key, Buffer.from(text), binding!);
}

/** Rewrite the seal version byte the way a newer build would have written it. */
function withSealVersion(sealed: Buffer, version: number): Buffer {
  const copy = Buffer.from(sealed);
  copy[7] = version;
  return copy;
}

/** The content-addressed location `StoryObjectStore` would publish to. */
async function objectPath(
  root: string,
  storyId: string,
  kind: "chunks" | "revisions",
  content: string
): Promise<string> {
  const hash = createHash("sha256").update(content, "utf8").digest("hex");
  const extension = kind === "chunks" ? ".txt" : ".json";
  const file = path.join(root, "stories", storyId, kind, hash.slice(0, 2), `${hash}${extension}`);
  await mkdir(path.dirname(file), { recursive: true });
  return file;
}

/**
 * A vault sealed by the real `encrypt`, so every payload it holds is sealed
 * the way production seals it. A hand-built vault is not good enough here:
 * acquiring the data-directory lock writes a settings payload, and a fixture
 * that left it plaintext would describe a vault `encrypt` never produces.
 *
 * The caller gets the Vault Key, which is what lets a test write the Seal
 * Version 1 bytes an older build would have left behind.
 */
async function sealedVault(
  t: TestContext,
  prefix: string,
  seed?: (root: string) => Promise<void>
): Promise<{ readonly root: string; readonly key: Uint8Array }> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const initializer = new DataDirectoryLock(root);
  await initializer.acquire();
  await initializer.release();
  await seed?.(root);
  await encryptVault({ dataDirectory: root, password: PASSWORD });
  const keyslot = parseKeyslot(
    await readFile(path.join(root, VAULT_KEYSLOT_FILE))
  );
  const key = await unsealKeyslot(PASSWORD, keyslot);
  const registration = registerVaultKey(root, key);
  t.after(() => registration.clear());
  return { root, key };
}

/** Move one sealed file back to Seal Version 1, as an older build wrote it. */
async function downgradeToVersionOne(
  key: Uint8Array,
  file: string,
  text: string
): Promise<void> {
  await writeFile(file, sealVaultBytes(key, Buffer.from(text)));
}

/** Put the Keyslot into a state that is not `sealed`. */
async function setKeyslotState(
  root: string,
  state: "sealing" | "unsealing"
): Promise<void> {
  const keyslotPath = path.join(root, VAULT_KEYSLOT_FILE);
  const keyslot = parseKeyslot(await readFile(keyslotPath));
  await writeFile(keyslotPath, encodeKeyslot(keyslotWithState(keyslot, state)), {
    mode: 0o600
  });
}

/**
 * The vault an older build would have left: every payload sealed, the one
 * story object still at Seal Version 1, and the ledger beside it unbound
 * because its path takes no binding either way.
 */
async function sealedVaultWithVersionOneObject(
  t: TestContext,
  prefix: string,
  text: string,
  state?: "sealing"
): Promise<{
  readonly root: string;
  readonly key: Uint8Array;
  readonly object: string;
  readonly ledger: string;
}> {
  const ledgerText = '{"schemaVersion":7}\n';
  let object = "";
  let ledger = "";
  const { root, key } = await sealedVault(t, prefix, async (created) => {
    object = await objectPath(created, "story-a", "chunks", text);
    await writeFile(object, text);
    ledger = path.join(created, "stories", "story-a", "manifest.json");
    await writeFile(ledger, ledgerText);
  });
  await downgradeToVersionOne(key, object, text);
  if (state !== undefined) await setKeyslotState(root, state);
  return { root, key, object, ledger };
}
