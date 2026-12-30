import { ProviderError } from "./errors.js";
import { plainHttpFetch } from "./provider-plain-http.js";

/** Plain HTTP marks a model server that the writer or a colleague runs. */
export function isPlainHttpServer(url: string): boolean {
  return new URL(url).protocol === "http:";
}

/** HTTPS stays on Fetch. Plain HTTP uses a fresh direct socket, so a slow
 * local prefill does not meet a deadline of Fetch itself. The writer selects
 * the protocol; both carry credentials. */
export async function providerFetch(
  input: string | URL,
  init: RequestInit = {}
): Promise<Response> {
  return await providerFetchInternal(input, init, false);
}

/** Presets may compose an explicitly modeled, non-secret query after matching
 * provider-owned metadata. Stored/user-supplied provider URLs remain query-free. */
export async function providerFetchWithPresetQuery(
  input: string | URL,
  init: RequestInit = {}
): Promise<Response> {
  return await providerFetchInternal(input, init, true);
}

async function providerFetchInternal(
  input: string | URL,
  init: RequestInit,
  allowPresetQuery: boolean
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
  if (url.protocol === "http:") {
    return await plainHttpFetch(url, init, { allowPresetQuery });
  }
  throw new ProviderError("Provider URLs must start with http:// or https://.");
}
