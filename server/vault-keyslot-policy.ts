import type { PrivateFilePolicy } from "./private-file-publication.js";

/** The publication policy for the Vault Keyslot file, shared by every pass
 *  that reads or replaces it. */
export const VAULT_KEYSLOT_POLICY: PrivateFilePolicy = Object.freeze({
  label: "Vault Keyslot",
  maxBytes: 16 * 1024
});
