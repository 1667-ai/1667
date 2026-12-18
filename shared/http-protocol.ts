import {
  isWorkerMethod,
  type WorkerMethod
} from "./worker-protocol.js";
import {
  isDiagnosticReference,
  type DiagnosticReference
} from "./diagnostic-reference.js";
import {
  isBoundedFailureCode
} from "./failure-envelope.js";
import {
  isProviderRecoveryContext,
  type ProviderRecoveryContext
} from "./provider-recovery.js";
import {
  HTTP_API_PROTOCOL_VERSION,
  HTTP_MAX_CLIENT_PROTOCOL_VERSION,
  HTTP_MIN_CLIENT_PROTOCOL_VERSION,
  AI_1667_PRODUCT,
  AI_1667_PRODUCT_VERSION,
  type BuildIdentity
} from "./build-identity.js";

export const HTTP_CLIENT_PROTOCOL_HEADER = "x-1667-client-protocol";
export const HTTP_SERVER_INSTANCE_HEADER = "x-1667-server-instance";
export const HTTP_FIDELITY_HEADER = "x-1667-fidelity";

export {
  HTTP_API_PROTOCOL_VERSION,
  HTTP_MAX_CLIENT_PROTOCOL_VERSION,
  HTTP_MIN_CLIENT_PROTOCOL_VERSION,
  AI_1667_PRODUCT,
  AI_1667_PRODUCT_VERSION
};

export interface HttpApiMetadata {
  buildIdentity: BuildIdentity;
  dataDirectoryClaimId: string;
  dataDirectoryPreferenceId: string;
  dataDirectoryId: string;
  serverInstanceId: string;
  recoveryWarnings: HttpRecoveryWarning[];
}

export interface HttpRecoveryWarning {
  mutationId: string;
  method: WorkerMethod;
  storyId: string | null;
  code: string;
  message: string;
  status: number | null;
  providerRecovery?: ProviderRecoveryContext;
  /** Additive protocol-v5 field; older clients ignore it. */
  diagnosticRef?: DiagnosticReference;
}

export function isHttpRecoveryWarning(
  value: unknown
): value is HttpRecoveryWarning {
  if (value === null || typeof value !== "object") return false;
  const warning = value as Partial<HttpRecoveryWarning>;
  return typeof warning.mutationId === "string"
    && isWorkerMethod(warning.method)
    && (warning.storyId === null || typeof warning.storyId === "string")
    && isBoundedFailureCode(warning.code)
    && typeof warning.message === "string"
    && (warning.status === null || Number.isSafeInteger(warning.status))
    && (warning.providerRecovery === undefined
      || isProviderRecoveryContext(warning.providerRecovery))
    && (warning.diagnosticRef === undefined
      || isDiagnosticReference(warning.diagnosticRef));
}

export function attachmentFilename(disposition: string | null, fallback: string): string {
  const match = /(?:^|;)\s*filename="([^"\\/]+)"(?:;|$)/i.exec(disposition ?? "");
  return match?.[1] || fallback;
}
