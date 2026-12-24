import { classifyHttpHost } from "../shared/http-host-class.js";
import { ProviderError } from "./errors.js";
import { pinnedPrivateHttpFetch } from "./provider-private-http.js";

export interface ProviderFetchPolicy {
  readonly allowInsecurePrivateHttp?: boolean;
}

/** A model server on this computer or on the writer's own network. */
export function isLocalModelServer(url: string): boolean {
  return new URL(url).protocol === "http:" && classifyHttpHost(url) !== "other";
}

/** HTTPS stays on Fetch. Credentialless plain HTTP uses a fresh direct socket
 * pinned to the resolved peer. A model server on this computer needs no
 * setting; a private-LAN server needs the opt-in. */
export async function providerFetch(
  input: string | URL,
  init: RequestInit = {},
  policy: ProviderFetchPolicy = {}
): Promise<Response> {
  return await providerFetchInternal(input, init, false, policy);
}

/** Presets may compose an explicitly modeled, non-secret query after matching
 * provider-owned metadata. Stored/user-supplied provider URLs remain query-free. */
export async function providerFetchWithPresetQuery(
  input: string | URL,
  init: RequestInit = {},
  policy: ProviderFetchPolicy = {}
): Promise<Response> {
  return await providerFetchInternal(input, init, true, policy);
}

async function providerFetchInternal(
  input: string | URL,
  init: RequestInit,
  allowPresetQuery: boolean,
  policy: ProviderFetchPolicy
): Promise<Response> {
  const url = input instanceof URL ? input : new URL(input);
  if (url.username !== "" || url.password !== "" || url.href.includes("#")) {
    throw new ProviderError("Provider URLs cannot contain credentials or fragments.");
  }
  if (url.protocol === "https:") {
    const providerRequest = new Request(url, { ...init, redirect: "manual" });
    try {
      // Pass the source signal explicitly too. Request.signal is a dependent
      // clone; Node can lose its abort propagation after GC-heavy work.
      return await fetch(
        providerRequest,
        init.signal === null || init.signal === undefined
          ? undefined
          : { signal: init.signal }
      );
    } finally {
      // Keep the Request follower reachable until fetch settles as well.
      void providerRequest.signal.aborted;
    }
  }
  const hostClass = url.protocol === "http:" ? classifyHttpHost(url.href) : "other";
  const lan = hostClass === "private-literal" || hostClass === "lan-hostname";
  // A local model server often runs under its own account (Ollama's Linux
  // service does), so its owner is not a reason to refuse it.
  if (hostClass === "loopback" || (lan && policy.allowInsecurePrivateHttp === true)) {
    return await pinnedPrivateHttpFetch(url, init, { allowPresetQuery });
  }
  throw new ProviderError(
    lan
      ? "This address uses plain HTTP on your network. Turn on Plain HTTP in Settings to use it."
      : "Plain HTTP works only for this computer or your own network. Use an HTTPS address."
  );
}
