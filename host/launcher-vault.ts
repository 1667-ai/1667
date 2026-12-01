import {
  decryptVault,
  encryptVault,
  type VaultPasswordProvider
} from "../server/vault-lifecycle.js";
import {
  resealVault,
  type VaultResealReport
} from "../server/vault-reseal.js";

export type VaultPassword = VaultPasswordProvider;

/** Encrypt one project with a caller-owned password source. */
export async function encryptProjectVault(
  dataDirectory: string,
  password: VaultPassword
): Promise<void> {
  await encryptVault({ dataDirectory, password });
}

/** Decrypt one project with a caller-owned password source. */
export async function decryptProjectVault(
  dataDirectory: string,
  password: VaultPassword
): Promise<void> {
  await decryptVault({
    dataDirectory,
    password
  });
}

/** Raise every version-1 story object in one project to Seal Version 2. */
export async function resealProjectVault(
  dataDirectory: string,
  password: VaultPassword
): Promise<VaultResealReport> {
  return await resealVault({
    dataDirectory,
    password: async () => await password({ command: "reseal", resume: false })
  });
}
