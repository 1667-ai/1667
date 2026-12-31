import {
  Agent,
  request,
  type ClientRequestArgs,
  type IncomingHttpHeaders
} from "node:http";
import { lookup } from "node:dns/promises";
import { isIP, Socket } from "node:net";
import { Readable, type Duplex } from "node:stream";
import { ProviderError } from "./errors.js";

export interface PlainHttpPolicy {
  readonly allowPresetQuery?: boolean;
}

/** Plain HTTP to the host the writer configured: resolve once, then connect to
 * the exact address without proxying or connection pooling. */
export async function plainHttpFetch(
  url: URL,
  init: RequestInit = {},
  policy: PlainHttpPolicy = {}
): Promise<Response> {
  if (policy.allowPresetQuery !== true && url.href.includes("?")) {
    throw new ProviderError("Provider URLs cannot contain a query.");
  }
  const headers = new Headers(init.headers);
  headers.set("connection", "close");
  const body = requestBody(init.body);
  if (body !== null && !headers.has("content-length")) {
    headers.set("content-length", String(body.byteLength));
  }
  const addresses = await resolveAddresses(url);
  // A name can answer with more than one family. A model server bound to only
  // one of them is reachable at the endpoint the writer configured, so the
  // first answer must not decide the outcome for all of them. The address that
  // connects is the address that serves the request.
  let lastError: unknown = null;
  for (const address of addresses) {
    const agent = new DirectAddressAgent(address);
    try {
      return await pinnedRequest(url, init, headers, body, agent);
    } catch (error) {
      lastError = error;
      // Only an address that never connected is safe to move on from. Once a
      // socket is up the provider may already have acted on this request, and
      // a generation is not something to send twice.
      if (agent.connected) throw error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new ProviderError("Model server could not be reached.");
}

async function pinnedRequest(
  url: URL,
  init: RequestInit,
  headers: Headers,
  body: Buffer | null,
  agent: DirectAddressAgent
): Promise<Response> {
  return await new Promise<Response>((resolve, reject) => {
    const outgoing = request(url, {
      method: init.method ?? "GET",
      headers: Object.fromEntries(headers.entries()),
      agent,
      signal: init.signal ?? undefined,
      maxHeaderSize: 64 * 1024
    }, (incoming) => {
      const status = incoming.statusCode ?? 0;
      if (status < 200 || status > 599) {
        incoming.destroy();
        reject(new ProviderError("Model server returned an invalid HTTP status."));
        return;
      }
      resolve(new Response(
        status === 204 || status === 205 || status === 304
          ? null
          : Readable.toWeb(incoming) as ReadableStream<Uint8Array>,
        {
          status,
          statusText: incoming.statusMessage,
          headers: responseHeaders(incoming.headers)
        }
      ));
    });
    outgoing.once("upgrade", (_response, socket) => {
      socket.destroy();
      agent.destroy();
      reject(new ProviderError("Model server attempted an unsupported HTTP protocol upgrade."));
    });
    outgoing.once("connect", (_response, socket) => {
      socket.destroy();
      agent.destroy();
      reject(new ProviderError("Model server attempted an unsupported HTTP tunnel."));
    });
    outgoing.once("error", (error) => {
      agent.destroy();
      reject(error);
    });
    if (body === null) outgoing.end();
    else outgoing.end(body);
  });
}

export class DirectAddressAgent extends Agent {
  private readonly pending = new Map<Socket, (error: Error | null) => void>();
  /** Whether a socket to the address was ever established. A caller that
   * is trying several addresses must not retry past this point. */
  private established = false;

  get connected(): boolean {
    return this.established;
  }

  constructor(private readonly address: string) {
    super({ keepAlive: false, maxSockets: 1 });
  }

  override createConnection(
    options: ClientRequestArgs,
    callback?: (error: Error | null, stream: Duplex) => void
  ): Duplex | null {
    const socket = new Socket();
    let completed = false;
    const finish = (error: Error | null) => {
      if (completed) return;
      completed = true;
      this.pending.delete(socket);
      if (error !== null) socket.destroy();
      callback?.(error, socket);
    };
    this.pending.set(socket, finish);
    socket.once("error", finish);
    socket.connect({
      host: this.address,
      port: requiredPort(options)
    }, () => {
      this.established = true;
      finish(null);
    });
    return null;
  }

  override destroy(): void {
    for (const finish of [...this.pending.values()]) {
      finish(new ProviderError("Model server connection was closed."));
    }
    super.destroy();
  }
}

async function resolveAddresses(url: URL): Promise<readonly string[]> {
  const host = unbracketed(url.hostname);
  if (isIP(host) !== 0) return [host];
  const answers = await lookup(host, { all: true, verbatim: true });
  return answers.map(({ address }) => address);
}

function requestBody(body: BodyInit | null | undefined): Buffer | null {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  throw new ProviderError("Plain HTTP requests support only bounded byte request bodies.");
}

function responseHeaders(headers: IncomingHttpHeaders): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach((item) => result.append(name, item));
    else result.set(name, value);
  }
  return result;
}

function requiredPort(options: ClientRequestArgs): number {
  const value = options.port === undefined
    ? 80
    : typeof options.port === "string" ? Number(options.port) : options.port;
  if (!Number.isInteger(value) || value! < 1 || value! > 65_535) {
    throw new ProviderError("Model server port is invalid.");
  }
  return value!;
}

function unbracketed(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
}
