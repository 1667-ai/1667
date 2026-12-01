import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DataDirectoryLock } from "../../server/data-directory-lock.js";
import {
  isSealed,
  parseKeyslot,
  sealVaultBytes,
  sealVersion,
  unsealKeyslot,
  VAULT_SEAL_VERSION_BOUND,
  VAULT_SEAL_VERSION_UNBOUND
} from "../../shared/vault-cipher.js";
import { VAULT_KEYSLOT_FILE } from "../../server/vault-lifecycle.js";
import {
  parseVaultCommand,
  runVaultDecrypt,
  runVaultEncrypt,
  runVaultReseal
} from "../src/vault-cli.js";

test("vault command parser accepts only project and password options", () => {
  assert.deepEqual(parseVaultCommand([
    "--data", "book", "--passphrase-file=secret"
  ]), { data: "book", global: false, passphraseFile: "secret" });
  assert.throws(() => parseVaultCommand(["--global", "--data", "book"]), /select different projects/);
  assert.throws(() => parseVaultCommand(["--unknown"]), /unknown vault option/);
});

test("vault commands name their unavailable operation", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-vault-cli-absent-"));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const missing = path.join(root, "missing-project");

  await assert.rejects(runVaultEncrypt(["--data", missing]), /nothing to encrypt/);
  await assert.rejects(runVaultDecrypt(["--data", missing]), /nothing to decrypt/);
  await assert.rejects(runVaultReseal(["--data", missing]), /nothing to reseal/);
});

test("vault commands use a passphrase file for a non-interactive round trip", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-vault-cli-"));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const dataDirectory = path.join(root, ".1667");
  const initializer = new DataDirectoryLock(dataDirectory);
  await initializer.acquire();
  await initializer.release();
  const story = path.join(dataDirectory, "story.json");
  const passphraseFile = path.join(root, "vault-password");
  await writeFile(story, "command vault sentinel");
  await writeFile(passphraseFile, "correct horse battery staple\n");

  await runVaultEncrypt(["--data", root, "--passphrase-file", passphraseFile], {
    write: () => true
  });
  assert.equal(isSealed(await readFile(story)), true);
  await runVaultDecrypt(["--data", root, "--passphrase-file", passphraseFile]);
  assert.equal(await readFile(story, "utf8"), "command vault sentinel");
});

test("the reseal command raises an older object and reports what it did", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-vault-cli-reseal-"));
  t.after(async () => await rm(root, { recursive: true, force: true }));
  const dataDirectory = path.join(root, ".1667");
  const initializer = new DataDirectoryLock(dataDirectory);
  await initializer.acquire();
  await initializer.release();
  const text = "cli reseal sentinel: the older chapter";
  const hash = createHash("sha256").update(text, "utf8").digest("hex");
  const object = path.join(
    dataDirectory, "stories", "story-a", "chunks", hash.slice(0, 2), `${hash}.txt`
  );
  await mkdir(path.dirname(object), { recursive: true });
  await writeFile(object, text);
  const passphraseFile = path.join(root, "vault-password");
  await writeFile(passphraseFile, "correct horse battery staple\n");
  await runVaultEncrypt(["--data", root, "--passphrase-file", passphraseFile], {
    write: () => true
  });

  // Put the object back to the Seal Version an older build would have left.
  const key = await unsealKeyslot(
    "correct horse battery staple",
    parseKeyslot(await readFile(path.join(dataDirectory, VAULT_KEYSLOT_FILE)))
  );
  await writeFile(object, sealVaultBytes(key, Buffer.from(text)));
  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_UNBOUND);

  let reported = "";
  await runVaultReseal(["--data", root, "--passphrase-file", passphraseFile], {
    write: (chunk: string) => {
      reported += chunk;
      return true;
    }
  });

  assert.equal(sealVersion(await readFile(object)), VAULT_SEAL_VERSION_BOUND);
  assert.match(reported, /Raised 1 story object to Seal Version 2/);
  // The vault still unseals through the ordinary command afterwards.
  await runVaultDecrypt(["--data", root, "--passphrase-file", passphraseFile]);
  assert.equal(await readFile(object, "utf8"), text);
});
