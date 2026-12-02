import path from "node:path";
import {
  isSealed,
  parseKeyslot,
  sealVaultBytes,
  sealVersion,
  unsealKeyslot,
  unsealVaultBytes,
  VAULT_SEAL_VERSION_BOUND
} from "../shared/vault-cipher.js";
import { VAULT_KEYSLOT_FILE } from "./data-directory-layout.js";
import { DataDirectoryLock } from "./data-directory-lock.js";
import { readOptionalPrivateFile } from "./private-file-publication.js";
import {
  assertSupportedSealVersions,
  assertVaultTraversalSafe,
  requireGroupCanShareBinding,
  transformFiles
} from "./vault-file-groups.js";
import { VAULT_KEYSLOT_POLICY } from "./vault-keyslot-policy.js";
import { vaultSealBinding } from "./vault-seal-binding.js";
import { VaultUnsealProgress } from "./vault-unseal-progress.js";

export interface VaultResealOptions {
  readonly dataDirectory: string;
  readonly password: VaultResealPassword;
  /** @internal Test seam for a crash after one durable reseal replacement. */
  readonly afterResealReplacement?: (files: readonly string[]) => Promise<void>;
}

export type VaultResealPassword = string | (() => Promise<string>);

export interface VaultResealReport {
  /** Story objects this run raised to Seal Version 2. */
  readonly resealed: number;
  /** Files this run left as they were, at either Seal Version. */
  readonly unchanged: number;
}

/**
 * Raise every version-1 story object in one sealed vault to Seal Version 2.
 *
 * `encrypt` leaves a file that already authenticates as it is, so a vault from
 * a build before Seal Version 2 keeps version 1 on each object it already
 * holds, and only a new object gets a Seal Binding. This pass closes that gap:
 * it opens each version-1 object with no binding and seals it again with the
 * binding its own name declares.
 *
 * The pass needs no progress record, which is what separates it from `decrypt`.
 * A Seal Version classifies each file on its own, so an interrupted run leaves
 * a vault that holds both versions, every file of which still opens, and a
 * second run finishes the rest. Plaintext never reaches the disk: each group
 * goes from one ciphertext to another through `transformFiles`, so an
 * interrupted run strands no readable prose and needs no witness to recover.
 *
 * A second run over a finished vault changes nothing and reports it.
 */
export async function resealVault(
  options: VaultResealOptions
): Promise<VaultResealReport> {
  const lock = new DataDirectoryLock(options.dataDirectory);
  await lock.acquire();
  try {
    const root = lock.authorityPath;
    const keyslotPath = path.join(root, VAULT_KEYSLOT_FILE);
    const bytes = await readOptionalPrivateFile(keyslotPath, VAULT_KEYSLOT_POLICY);
    if (bytes === null) throw new Error("reseal requires a Vault Keyslot");
    const keyslot = parseKeyslot(bytes);
    if (keyslot.state !== "sealed") {
      throw new Error(
        "reseal requires a sealed vault; run 1667 encrypt or 1667 decrypt to finish the current pass first"
      );
    }
    if (lock.dataFormat !== 5) throw new Error("reseal requires data format 5");
    // A witness carries plaintext that a `decrypt` run has already published,
    // and that plaintext can begin with the seal prefix. Resealing beside one
    // would seal published plaintext as though it were ciphertext.
    await VaultUnsealProgress.assertAbsent(root);
    await assertVaultTraversalSafe(root);
    // A version this build cannot open belongs to a newer build. Refusing
    // before anything changes keeps the vault exactly as it was.
    await assertSupportedSealVersions(root);
    const password = typeof options.password === "string"
      ? options.password
      : await options.password();
    const key = await unsealKeyslot(password, keyslot);
    return await resealFiles(root, key, options.afterResealReplacement);
  } finally {
    await lock.release();
  }
}

async function resealFiles(
  root: string,
  key: Uint8Array,
  afterReplacement: ((files: readonly string[]) => Promise<void>) | undefined
): Promise<VaultResealReport> {
  let resealed = 0;
  let unchanged = 0;
  await transformFiles(root, async (files, file, bytes, binding) => {
    if (!isSealed(bytes)) {
      throw new Error(
        `cannot reseal ${file}: a sealed vault holds no plaintext payload. `
        + "Run 1667 encrypt to finish an interrupted seal pass first."
      );
    }
    const version = sealVersion(bytes);
    if (binding === null) {
      // This path takes no binding, so Seal Version 1 is its finished state.
      // A version-2 file here is one no 1667 build writes and none can read,
      // because opening it needs a binding this path cannot supply.
      if (version === VAULT_SEAL_VERSION_BOUND) {
        throw new Error(
          `cannot reseal ${file}: this path takes no Seal Binding, but the file holds Seal Version 2`
        );
      }
      unchanged += 1;
      return null;
    }
    if (version === VAULT_SEAL_VERSION_BOUND) {
      unchanged += 1;
      return null;
    }
    // Every alias must agree before one ciphertext is published at all of
    // them, exactly as the seal pass requires.
    requireGroupCanShareBinding(root, files, binding);
    let plaintext: Buffer;
    try {
      plaintext = unsealVaultBytes(key, bytes, file);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`cannot reseal ${file}: ${message}`, { cause: error });
    }
    const sealed = sealVaultBytes(key, plaintext, binding);
    resealed += 1;
    return sealed;
  }, afterReplacement);
  return { resealed, unchanged };
}
