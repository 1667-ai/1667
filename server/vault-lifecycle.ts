import { randomBytes } from "node:crypto";
import path from "node:path";
import {
  createKeyslot,
  encodeKeyslot,
  isSealed,
  keyslotWithState,
  parseKeyslot,
  sealVaultBytes,
  unsealKeyslot,
  unsealVaultBytes,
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
import { VaultUnsealProgress } from "./vault-unseal-progress.js";
import {
  assertSupportedSealVersions,
  assertVaultTraversalSafe,
  requireAgreedGroupBinding,
  requireGroupCanShareBinding,
  transformFiles
} from "./vault-file-groups.js";

export { VAULT_KEYSLOT_FILE } from "./data-directory-layout.js";

const VAULT_KEYSLOT_POLICY: PrivateFilePolicy = Object.freeze({
  label: "Vault Keyslot",
  maxBytes: 16 * 1024
});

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

