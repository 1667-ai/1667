import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import test from "node:test";
import {
  providerFetch,
  providerFetchWithPresetQuery
} from "../server/provider-fetch.js";
import { DirectAddressAgent } from "../server/provider-plain-http.js";
import { streamCompletion } from "../server/providers.js";
import type { PromptPlan } from "../shared/prompt-plan.js";

test("plain HTTP reaches a server on this computer", async (t) => {
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    assert.equal(request.url, "/v1/models");
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"data":');
    response.end("[]}");
  });
  const origin = await listen(t, server);

  const response = await providerFetch(`${origin}/v1/models`);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: [] });
  assert.equal(requests, 1);
});

test("local plain HTTP permits an explicitly composed preset query", async (t) => {
  const server = createServer((request, response) => {
    assert.equal(
      request.url,
      "/props?model=..%2Fmodels%2Fstory.gguf&autoload=false"
    );
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"default_generation_settings":{"n_ctx":4096}}');
  });
  const origin = await listen(t, server);
  const propsUrl = new URL(`${origin}/props`);
  propsUrl.searchParams.set("model", "../models/story.gguf");
  propsUrl.searchParams.set("autoload", "false");

  const response = await providerFetchWithPresetQuery(propsUrl);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    default_generation_settings: { n_ctx: 4096 }
  });
});

test("local plain HTTP keeps source cancellation through response-body reads", async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"data":');
  });
  const origin = await listen(t, server);
  const controller = new AbortController();

  const response = await providerFetch(`${origin}/v1/models`, {
    signal: controller.signal
  });
  const body = response.text();
  controller.abort(new Error("caller canceled the body read"));

  await assert.rejects(body, /caller canceled the body read|aborted/i);
});

test("plain HTTP carries the API key and custom headers", async (t) => {
  const server = createServer((request, response) => {
    response.end(JSON.stringify([
      request.headers.authorization,
      request.headers["x-tenant"]
    ]));
  });
  const origin = await listen(t, server);

  const response = await providerFetch(`${origin}/v1/models`, {
    headers: { authorization: "Bearer local-key", "x-tenant": "writers" }
  });

  assert.deepEqual(await response.json(), ["Bearer local-key", "writers"]);
});

test("plain HTTP rejects URLs that hold credentials or an unplanned query", async () => {
  const cases = [
    ["http://user:secret@127.0.0.1:1/v1/models", /cannot contain credentials/],
    ["http://127.0.0.1:1/v1/models?token=secret", /cannot contain a query/],
    ["http://127.0.0.1:1/v1/models?", /cannot contain a query/]
  ] as const;
  for (const [url, message] of cases) await assert.rejects(providerFetch(url), message);
});

test("provider requests never follow redirects", async (t) => {
  let redirectedRequests = 0;
  const server = createServer((request, response) => {
    if (request.url === "/redirected") redirectedRequests += 1;
    response.writeHead(302, { location: "/redirected" });
    response.end();
  });
  const origin = await listen(t, server);

  const response = await providerFetch(`${origin}/start`);

  assert.equal(response.status, 302);
  assert.equal(redirectedRequests, 0);
});

test("local plain HTTP rejects protocol upgrades instead of hanging", async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(101, {
      connection: "upgrade",
      upgrade: "fixture"
    });
    response.end();
  });
  const origin = await listen(t, server);

  await assert.rejects(
    providerFetch(`${origin}/upgrade`, {
      signal: AbortSignal.timeout(1_000)
    }),
    /unsupported HTTP protocol upgrade/
  );
});

test("plain HTTP reaches a server by its network address", async (t) => {
  const address = networkIpv4Address();
  if (address === null) {
    t.skip("no network IPv4 interface is available");
    return;
  }
  const server = createServer((_request, response) => { response.end("network-ready"); });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, address, resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error === undefined ? resolve() : reject(error));
  }));
  const port = (server.address() as AddressInfo).port;

  const response = await providerFetch(`http://${address}:${port}/v1/models`);

  assert.equal(await response.text(), "network-ready");
});

test("plain HTTP agent destroys sockets that have not connected yet", async () => {
  const agent = new DirectAddressAgent("192.0.2.1");
  const completed = new Promise<Error | null>((resolve) => {
    assert.equal(agent.createConnection({
      host: "192.0.2.1",
      port: 9
    }, (error) => resolve(error)), null);
  });

  agent.destroy();

  assert.match((await completed)?.message ?? "", /connection was closed/);
});

test("keyless local generation streams through the provider adapter", async (t) => {
  const server = createServer((request, response) => {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([
      'data: {"choices":[{"delta":{"content":"local"}}]}',
      'data: {"choices":[{"delta":{"content":" model"}}]}',
      "data: [DONE]",
      "",
      ""
    ].join("\n\n"));
  });
  const origin = await listen(t, server);
  const prompt: PromptPlan = {
    operation: "continue",
    turns: [{
      role: "user",
      blocks: [{
        stability: "volatile",
        kind: "request",
        text: "Continue.",
        boundaryAfter: "none"
      }]
    }]
  };
  let output = "";
  for await (const delta of streamCompletion({
    provider: "openai-compatible",
    baseUrl: `${origin}/v1`,
    model: "fixture",
    apiKeyEnv: null,
    temperature: 0,
    maxTokens: 32,
    systemPrompt: "Test.",
    contextWindow: null
  }, prompt, new AbortController().signal)) output += delta;

  assert.equal(output, "local model");
});

async function listen(
  t: test.TestContext,
  server: ReturnType<typeof createServer>
): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error === undefined ? resolve() : reject(error));
  }));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

/** Any address that is not loopback, a VPN address such as Tailscale included. */
function networkIpv4Address(): string | null {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return null;
}
