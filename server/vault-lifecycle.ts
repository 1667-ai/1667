import { constants } from "node:fs";
import { link, lstat, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import {
  createKeyslot,
  encodeKeyslot,
  isSealed,
  keyslotWithState,
  parseKeyslot,
  sealVaultBytes,
  sealVersion,
  unsealKeyslot,
  unsealVaultBytes,
  VAULT_SEAL_OVERHEAD,
  VAULT_SEAL_VERSION_BOUND,
  VAULT_SEAL_VERSION_UNBOUND,
  VaultSealVersionError
} from "../shared/vault-cipher.js";
import {
  VAULT_KEYSLOT_FILE
} from "./data-directory-layout.js";
import { publishDataDirectoryOwnerMarker } from "./data-directory-format.js";
import { DataDirectoryLock } from "./data-directory-lock.js";
import {
  publishPrivateFileNoReplace,
  readOptionalPrivateFile,
  removePrivateFile,
  type PrivateFilePolicy
} from "./private-file-publication.js";
import { replacePrivateFile } from "./private-file-replacement.js";
import { syncDirectory } from "./story-lifecycle.js";
import { isVaultControlPath } from "./vault-key-registry.js";
import { vaultSealBinding } from "./vault-seal-binding.js";
import {
  isVaultUnsealProgressPath,
  VaultUnsealProgress
} from "./vault-unseal-progress.js";

export { VAULT_KEYSLOT_FILE } from "./data-directory-layout.js";

const VAULT_KEYSLOT_POLICY: PrivateFilePolicy = Object.freeze({
  label: "Vault Keyslot",
  maxBytes: 16 * 1024
});
const VAULT_REPLACE_RESIDUE = /^\.1667-vault-replace-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;
const RUN_RECORD_ATOMIC_RESIDUE = /^run\.json\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/;

interface VaultFileEntry {
  readonly file: string;
  readonly group: string;
  readonly isControl: boolean;
}

interface VaultInodeGroup {
  readonly group: string;
  readonly representative: string;
  readonly controls: string[];
  readonly payloads: string[];
}

export interface VaultLifecycleOptions {
  readonly dataDirectory: string;
  readonly password: VaultPassword;
}

export interface VaultDecryptLifecycleOptions {
  readonly dataDirectory: string;
  readonly password?: VaultPassword;
  /** @internal Test seam for a crash after one durable unseal replacement. */
  readonly afterUnsealReplacement?: (files: readonly string[]) => Promise<void>;
}

export type VaultPassword = string | VaultPasswordProvider;

/** The lifecycle calls this only after it owns the data-directory lock. */
export type VaultPasswordProvider = (
  request: VaultPasswordRequest
) => Promise<string>;

export interface VaultPasswordRequest {
  readonly command: "encrypt" | "decrypt";
  readonly resume: boolean;
}

/** Seal one stopped vault. A second call resumes an interrupted seal pass. */
export async function encryptVault(options: VaultLifecycleOptions): Promise<void> {
  const lock = new DataDirectoryLock(options.dataDirectory);
  await lock.acquire();
  try {
    const root = lock.authorityPath;
    const keyslotPath = path.join(root, VAULT_KEYSLOT_FILE);
    const bytes = await readOptionalPrivateFile(keyslotPath, VAULT_KEYSLOT_POLICY);
    if (bytes === null) {
      if (lock.dataFormat !== 4) throw new Error("encrypt requires data format 4 and no Vault Keyslot");
      await VaultUnsealProgress.assertAbsent(root);
      await assertVaultTraversalSafe(root);
      await assertSupportedSealVersions(root);
      const password = await resolveVaultPassword(options.password, {
        command: "encrypt",
        resume: false
      });
      const key = randomBytes(32);
      const keyslot = await createKeyslot(password, key);
      await publishPrivateFileNoReplace(
        keyslotPath,
        encodeKeyslot(keyslotWithState(keyslot, "sealing")),
        VAULT_KEYSLOT_POLICY
      );
      await publishDataDirectoryOwnerMarker(root, 5);
      await sealFiles(root, key);
      await replaceKeyslotState(keyslotPath, keyslot, "sealed");
      return;
    }
    const keyslot = parseKeyslot(bytes);
    if (keyslot.state !== "sealing") {
      throw new Error("vault is not ready to encrypt; run 1667 decrypt first if it is sealed");
    }
    if (lock.dataFormat !== 4 && lock.dataFormat !== 5) {
      throw new Error("encrypt resume requires data format 4 or 5");
    }
    await VaultUnsealProgress.assertAbsent(root);
    await assertVaultTraversalSafe(root);
    await assertSupportedSealVersions(root);
    const password = await resolveVaultPassword(options.password, {
      command: "encrypt",
      resume: true
    });
    const key = await unsealKeyslot(password, keyslot);
    if (lock.dataFormat === 4) await publishDataDirectoryOwnerMarker(root, 5);
    await sealFiles(root, key);
    await replaceKeyslotState(keyslotPath, keyslot, "sealed");
  } finally {
    await lock.release();
  }
}

/** Unseal one stopped vault. A second call resumes an interrupted unseal pass. */
export async function decryptVault(options: VaultDecryptLifecycleOptions): Promise<void> {
  const lock = new DataDirectoryLock(options.dataDirectory);
  await lock.acquire();
  try {
    const root = lock.authorityPath;
    const keyslotPath = path.join(root, VAULT_KEYSLOT_FILE);
    const bytes = await readOptionalPrivateFile(keyslotPath, VAULT_KEYSLOT_POLICY);
    if (bytes === null) throw new Error("decrypt requires a Vault Keyslot");
    const keyslot = parseKeyslot(bytes);
    if (keyslot.state === "unsealing" && lock.dataFormat === 4) {
      await (await VaultUnsealProgress.load(root)).clear();
      await removePrivateFile(keyslotPath, VAULT_KEYSLOT_POLICY);
      return;
    }
    if (keyslot.state !== "sealed" && keyslot.state !== "unsealing") {
      throw new Error("vault is still sealing; run 1667 encrypt again");
    }
    if (lock.dataFormat !== 5) throw new Error("decrypt requires data format 5");
    await assertVaultTraversalSafe(root);
    if (options.password === undefined) {
      throw new Error("Vault Password is required to decrypt this vault");
    }
    const password = await resolveVaultPassword(options.password, {
      command: "decrypt",
      resume: keyslot.state === "unsealing"
    });
    const key = await unsealKeyslot(password, keyslot);
    if (keyslot.state === "sealed") {
      await replaceKeyslotState(keyslotPath, keyslot, "unsealing");
    }
    const progress = await unsealFiles(root, key, options.afterUnsealReplacement);
    await publishDataDirectoryOwnerMarker(root, 4);
    await progress.clear();
    await removePrivateFile(keyslotPath, VAULT_KEYSLOT_POLICY);
  } finally {
    await lock.release();
  }
}

async function resolveVaultPassword(
  password: VaultPassword,
  request: VaultPasswordRequest
): Promise<string> {
  return typeof password === "string" ? password : await password(request);
}

async function replaceKeyslotState(
  keyslotPath: string,
  keyslot: ReturnType<typeof parseKeyslot>,
  state: "sealing" | "sealed" | "unsealing"
): Promise<void> {
  await replacePrivateFile(
    keyslotPath,
    encodeKeyslot(keyslotWithState(keyslot, state)),
    VAULT_KEYSLOT_POLICY
  );
}

async function sealFiles(root: string, key: Uint8Array): Promise<void> {
  await transformFiles(root, async (files, file, bytes, binding) => {
    requireGroupCanShareBinding(root, files, binding);
    if (!isSealed(bytes)) return sealVaultBytes(key, bytes, binding ?? undefined);
    try {
      // A sealed file must authenticate with this vault key before a resumed
      // pass can classify it as complete. A non-authentic magic prefix is
      // ordinary plaintext and gets one normal seal. A version-1 file
      // authenticates here even when its path takes a binding, so a resumed
      // pass leaves it as it is and the vault keeps both versions.
      unsealVaultBytes(key, bytes, file, binding ?? undefined);
      return null;
    } catch (error) {
      // A seal version this build cannot open is a newer build's work, not
      // plaintext. Sealing it again would bury a readable file one layer
      // deeper, so the pass stops and says which file needs the newer build.
      if (error instanceof VaultSealVersionError) throw error;
      return sealVaultBytes(key, bytes, binding ?? undefined);
    }
  });
}

async function unsealFiles(
  root: string,
  key: Uint8Array,
  afterReplacement: ((files: readonly string[]) => Promise<void>) | undefined
): Promise<VaultUnsealProgress> {
  const progress = await VaultUnsealProgress.load(root, key);
  await transformFiles(root, async (files, file, bytes, binding) => {
    const matching = files.map((path) => progress.matches(path, bytes));
    if (matching.every(Boolean)) return null;
    if (matching.some(Boolean)) {
      throw new Error(`Vault unseal progress disagrees with hard-link group: ${file}`);
    }
    if (!isSealed(bytes)) {
      if (files.some((path) => progress.has(path))) {
        throw new Error(`Vault unseal progress does not match plaintext: ${file}`);
      }
      throw new Error(`cannot unseal ${file}: sealed vault file is plaintext without a progress witness`);
    }
    requireAgreedGroupBinding(root, files, bytes, binding);
    let plaintext: Buffer;
    try {
      plaintext = unsealVaultBytes(key, bytes, file, binding ?? undefined);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `cannot unseal ${file}: ${message}. Delete this file if its plaintext is unrecoverable, then run 1667 decrypt again.`,
        { cause: error }
      );
    }
    await progress.record(files, plaintext);
    return plaintext;
  }, afterReplacement);
  return progress;
}

async function transformFiles(
  root: string,
  transform: (
    files: readonly string[],
    file: string,
    bytes: Buffer,
    binding: Buffer | null
  ) => Promise<Uint8Array | null>,
  afterReplacement?: (files: readonly string[]) => Promise<void>
): Promise<void> {
  const groups = await collectVaultInodeGroups(root);
  for (const group of groups.values()) {
    if (group.payloads.length === 0) continue;
    if (group.controls.length !== 0) throw mixedVaultInodeGroup(group);
    const files = group.payloads;
    const first = files[0]!;
    const bytes = await readFile(first);
    const replacement = await transform(
      files,
      first,
      bytes,
      vaultSealBinding(path.relative(root, first))
    );
    if (replacement === null) continue;
    await replaceInodeGroup(files, replacement);
    await afterReplacement?.(files);
  }
}

/**
 * Refuse a bound hard-link group whose paths do not share one binding.
 *
 * A legitimate group holds one content-addressed object, whose binding leaves
 * the story out, so every alias agrees. A group that disagrees is a hard link
 * nothing in 1667 creates, and unsealing it would publish one alias's
 * plaintext at every other name through `replaceInodeGroup`. That is the
 * relocation the bound seal exists to refuse.
 *
 * Only the unseal pass calls this, and only once the progress witnesses have
 * had their say: a witnessed plaintext replacement can carry the seal prefix
 * and any version byte, and that plaintext is already published, so judging it
 * as ciphertext would refuse a vault that is mid-recovery. The seal pass needs
 * no such check, because it publishes ciphertext rather than plaintext.
 *
 * An unbound group keeps its historical freedom. Those files authenticate no
 * location at all, so a check would reject vaults that open today without
 * protecting anything.
 */
function requireAgreedGroupBinding(
  root: string,
  files: readonly string[],
  bytes: Buffer,
  binding: Buffer | null
): void {
  if (files.length === 1 || sealVersion(bytes) !== VAULT_SEAL_VERSION_BOUND) return;
  const alias = disagreeingAlias(root, files, binding);
  if (alias !== null) {
    throw new Error(
      `Vault hard-link group disagrees on its seal binding: ${files[0]!} and ${alias}`
    );
  }
}

/**
 * Refuse a hard-link group that cannot share one binding, before `encrypt`
 * seals it.
 *
 * The seal pass takes the binding of the first alias and publishes one
 * ciphertext at every name in the group through `replaceInodeGroup`. An alias
 * that takes a different binding could not open that ciphertext, so sealing
 * would turn a readable vault into an unreadable one. A group of object
 * aliases always agrees, because an object's binding leaves its story out, so
 * a group that disagrees is a hard link 1667 never creates.
 *
 * An unbound first alias needs no check. It seals to a version-1 file, which
 * authenticates no location, so every alias in the group still opens it.
 */
function requireGroupCanShareBinding(
  root: string,
  files: readonly string[],
  binding: Buffer | null
): void {
  if (files.length === 1) return;
  const alias = disagreeingAlias(root, files, binding);
  if (alias !== null) {
    throw new Error(
      `Vault hard-link group cannot share one seal binding: ${files[0]!} and ${alias}`
    );
  }
}

/** The first alias in `files` whose own binding differs from `binding`, or
 * null when every alias agrees. The first entry is the one `binding` came
 * from, so the walk starts after it. */
function disagreeingAlias(
  root: string,
  files: readonly string[],
  binding: Buffer | null
): string | null {
  for (const alias of files.slice(1)) {
    if (!bindingsAgree(binding, vaultSealBinding(path.relative(root, alias)))) {
      return alias;
    }
  }
  return null;
}

/**
 * Whether two paths of one hard-link group can hold the same ciphertext.
 *
 * Two unbound paths agree, because a version-1 file authenticates no location
 * and opens at either name. Two object paths agree when they name the same
 * object. A bound path and an unbound path never agree: one of the two names
 * could not open whichever seal the other one needs.
 *
 * The answer does not depend on which path is asked first, so a group gets the
 * same verdict however the filesystem orders it.
 */
function bindingsAgree(left: Buffer | null, right: Buffer | null): boolean {
  if (left === null || right === null) return left === right;
  return left.equals(right);
}

/**
 * Refuse a seal version this build cannot open before `encrypt` changes
 * anything.
 *
 * `sealFiles` refuses one too, but by then the Keyslot and the format-5 marker
 * are published and some files are sealed, which strands a vault that was
 * usable: a retry raises the same error, and `decrypt` and startup both refuse
 * the sealing state. Reading eight bytes for each group first keeps that
 * refusal harmless.
 *
 * Only `encrypt` runs this. `decrypt` works through witnessed plaintext
 * replacements, whose bytes can begin with the seal prefix and any version
 * byte, so judging them here would refuse a vault that is mid-recovery.
 * `encrypt` has already established that no witness exists.
 */
async function assertSupportedSealVersions(root: string): Promise<void> {
  const groups = await collectVaultInodeGroups(root);
  for (const group of groups.values()) {
    const file = group.payloads[0];
    if (file === undefined) continue;
    const header = await readSealHeader(file);
    if (header === null || !isSealed(header)) continue;
    const version = sealVersion(header);
    if (version !== VAULT_SEAL_VERSION_UNBOUND && version !== VAULT_SEAL_VERSION_BOUND) {
      throw new VaultSealVersionError(version, file);
    }
  }
}

async function readSealHeader(file: string): Promise<Buffer | null> {
  const handle = await open(file, constants.O_RDONLY);
  try {
    const header = Buffer.alloc(VAULT_SEAL_OVERHEAD);
    const { bytesRead } = await handle.read(header, 0, header.byteLength, 0);
    return bytesRead < header.byteLength ? null : header;
  } finally {
    await handle.close();
  }
}

async function assertVaultTraversalSafe(root: string): Promise<void> {
  const groups = await collectVaultInodeGroups(root);
  for (const group of groups.values()) {
    if (group.controls.length !== 0 && group.payloads.length !== 0) {
      throw mixedVaultInodeGroup(group);
    }
  }
}

async function collectVaultInodeGroups(root: string): Promise<Map<string, VaultInodeGroup>> {
  const groups = new Map<string, VaultInodeGroup>();
  for await (const entry of vaultFiles(root)) {
    const group = groups.get(entry.group);
    if (group === undefined) {
      groups.set(entry.group, {
        group: entry.group,
        representative: entry.file,
        controls: entry.isControl ? [entry.file] : [],
        payloads: entry.isControl ? [] : [entry.file]
      });
    } else if (entry.isControl) {
      group.controls.push(entry.file);
    } else {
      group.payloads.push(entry.file);
    }
  }
  for (const group of groups.values()) {
    const info = await lstat(group.representative, { bigint: true });
    if (!info.isFile() || `${info.dev}:${info.ino}` !== group.group) {
      throw new Error(`Vault hard-link group changed during traversal: ${group.representative}`);
    }
    const aliases = BigInt(group.controls.length + group.payloads.length);
    if (info.nlink !== aliases) {
      throw new Error(`Vault hard-link group has aliases outside the data directory: ${group.representative}`);
    }
  }
  return groups;
}

function mixedVaultInodeGroup(group: VaultInodeGroup): Error {
  return new Error(
    `Vault hard-link group mixes control and payload paths: ${group.controls[0]!} and ${group.payloads[0]!}`
  );
}

async function* vaultFiles(root: string, relative = ""): AsyncGenerator<VaultFileEntry> {
  const directory = path.join(root, relative);
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const nextRelative = relative === "" ? entry.name : path.join(relative, entry.name);
    const file = path.join(root, nextRelative);
    if (isVaultUnsealProgressPath(root, nextRelative)) continue;
    const info = await lstat(file, { bigint: true });
    if (info.isDirectory()) {
      yield* vaultFiles(root, nextRelative);
      continue;
    }
    if (!info.isFile()) {
      throw new Error(`Vault contains an unsupported filesystem entry: ${file}`);
    }
    if (relative === "" && RUN_RECORD_ATOMIC_RESIDUE.test(entry.name)) {
      await unlink(file);
      await syncDirectory(directory);
      continue;
    }
    if (VAULT_REPLACE_RESIDUE.test(entry.name)) {
      await unlink(file);
      await syncDirectory(directory);
      continue;
    }
    yield {
      file,
      group: `${info.dev}:${info.ino}`,
      isControl: isVaultControlPath(root, nextRelative)
    };
  }
}

async function replaceInodeGroup(files: readonly string[], bytes: Uint8Array): Promise<void> {
  const first = files[0]!;
  const info = await lstat(first);
  const temporary = path.join(path.dirname(first), `.1667-vault-replace-${randomUUID()}.tmp`);
  const handle = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    info.mode & 0o777
  );
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, first);
  await syncDirectory(path.dirname(first));
  for (const alias of files.slice(1)) {
    const aliasTemporary = path.join(path.dirname(alias), `.1667-vault-replace-${randomUUID()}.tmp`);
    await link(first, aliasTemporary);
    await rename(aliasTemporary, alias);
    await syncDirectory(path.dirname(alias));
  }
}
