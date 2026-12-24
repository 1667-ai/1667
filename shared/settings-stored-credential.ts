import type { CredentialReferenceV2 } from "./settings-v2-types.js";

export function storedCredentialSecretId(
  auth: CredentialReferenceV2
): string | null {
  return auth.type === "bearer-stored" || auth.type === "header-stored"
    ? auth.secretId
    : null;
}
