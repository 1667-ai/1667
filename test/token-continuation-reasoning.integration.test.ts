import assert from "node:assert/strict";
import test from "node:test";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { GenerationAdmissionRegistry } from "../server/generation-admission.js";
import { continueStory } from "../server/generation-http.js";
import { commitNode } from "../server/node-commit.js";
import { PromptCacheRuntime } from "../server/provider-cache-policy.js";
import type { SettingsStore } from "../server/settings.js";
import { effectiveStandardGenerationRuntime } from "../server/settings-runtime-resolver.js";
import { StoryStore } from "../server/stories.js";
import { sha256 } from "../server/story-format.js";
import { EMPTY_SAMPLING_V2 } from "../shared/settings-v2-types.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest } from "./provider-http-fixture.js";
import { documentFor } from "./sampling-e2e-fixtures.js";
import { initializedFormat2Directory } from "./settings-store-fixtures.js";
import { renderTemplate, setTokenRoute, step } from "./token-continuation-fixture.js";

providerTest("KoboldCpp keeps prose choices when the thought or a removed stop quotes the prose", async (t) => {
  const cases = [
    { name: "plain" }, { name: "repeated", stop: "Moon" }, { name: "partial", stop: "Chapter" },
    { name: "split" }, { name: "inkling" }, { name: "leading" }, { name: "line-break" }
  ];
  let scenario = cases[0]!;
  const model = await fakeModel(t, (_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const { name, stop } = scenario;
    const split = name === "split";
    const inkling = name === "inkling";
    const lineBreak = name === "line-break";
    const leading = name === "leading" || lineBreak;
    const boundary = inkling
      ? ["<|end_message|>", "<|message_model|>", "<|content_text|>"]
      : [lineBreak ? "</think>\n" : "</think>"];
    const punctuation = stop === "Chapter";
    const tail = stop ? [step(punctuation ? ".\n" : "\n", " "), step(stop, "Sky")] : [];
    const choices = [
      ...(leading ? [{ delta: { content: "\n" } }] : []),
      { delta: { reasoning_content: split ? "Try 灯Moon" : "Try Moon" } },
      { delta: { content: lineBreak ? "\nMo" : "Mo" } },
      { delta: { content: "" }, logprobs: { content: [
        ...(leading ? [step("\n", " ")] : []),
        step(inkling ? "<|content_thinking|>" : "<think>", ""), step("Try ", "Pick "),
        // KoboldCpp drops incomplete UTF-8 bytes from each probability entry.
        ...(split ? [step("", "", []), step("", "", [])] : []),
        step("Moon", "Star"), ...boundary.map((token) => step(token, " ")), step("Moon", "Sun"), ...tail
      ] } },
      { delta: { content: punctuation ? "on." : "on" } }
    ];
    for (const choice of choices) response.write("data: " + JSON.stringify({ choices: [choice] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-batch-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl, "koboldcpp", ["\nMoon", "\nChapter"]);
  for (scenario of cases) {
    const { id } = await api.createStory("Moonlight");
    const result = await api.continueStory(id, "", "batch-" + scenario.name, { parentId: null }, () => {}, new AbortController().signal);
    const take = result!.payload.path[0]!;
    const { steps } = await api.getTokenProbabilities(id, take.id);
    assert.equal(take.text, scenario.stop === "Chapter" ? "Moon." : "Moon");
    assert.equal(steps.map((entry) => entry.token).join(""), take.text);
    assert.equal(steps[0]!.alternatives[2]!.token, "Sun");
  }
});

providerTest("Stop during llama.cpp token lookup preserves the generation record and thought", async (t) => {
  const cancel = new AbortController();
  let received!: () => void;
  const displayed = new Promise<void>((resolve) => { received = resolve; });
  const model = await fakeModel(t, async (body, response) => {
    if (body.with_pieces) {
      await displayed;
      cancel.abort();
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"reasoning_content":"Start at night."}}]}\n\n');
    const sample = { ...step("Moon", "Sun"), id: 45, top_logprobs: [{ id: 46, token: "Sun", logprob: -0.1 }] };
    const choice = { delta: { content: "Moon" }, logprobs: { content: [sample] } };
    response.end("data: " + JSON.stringify({ choices: [choice] }) + "\n\ndata: [DONE]\n\n");
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-cancel-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Moonlight");
  let text = "";
  const stopped = await api.continueStory(id, "", "lookup", { parentId: null }, (delta) => {
    text += delta;
    received();
  }, cancel.signal);
  assert.equal(stopped, null);
  assert.equal(text, "Moon");
  const take = (await api.createNode(id, { parentId: null, text, genId: "lookup", instruction: "" })).path[0]!;
  assert.equal((await api.getGenerationRecords(id, take.id)).length, 1);
  assert.equal((await api.getReasoning(id, take.id)).text, "Start at night.");
});

for (const stop of [false, true]) {
  test("a token prefill preserves the thought and prose credential check on " + (stop ? "Stop" : "completion"), async (t) => {
    const env = "AI_1667_TOKEN_REASONING_FIXTURE";
    process.env[env] = "fixture-moonlight";
    t.after(() => { delete process.env[env]; });
    const base = documentFor("https://models.example", "llama-cpp", "test-model", EMPTY_SAMPLING_V2);
    const connection = base.models[base.profiles.default!.modelId]!.connectionId;
    const runtime = effectiveStandardGenerationRuntime({
      ...base, connections: {
        ...base.connections, [connection]: { ...base.connections[connection]!, auth: { type: "bearer-env", env } }
      }
    });
    const settings = { loadGeneration: async () => runtime } as unknown as SettingsStore;
    const stories = new StoryStore(await initializedFormat2Directory(t, "1667-token-reasoning-"));
    await stories.init();
    const admission = new GenerationAdmissionRegistry();
    let thought = "Follow the light.";
    t.mock.method(globalThis, "fetch", async (request: Request) => {
      if (request.url.endsWith("/apply-template")) return Response.json({ prompt: renderTemplate(await request.json()) });
      const chunks = [{ reasoning_content: thought }, { content: "moonlight filled the clearing beyond the pines." }];
      const stream = chunks.map((delta) => "data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n").join("");
      const body = stop ? new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(stream));
          request.signal.addEventListener("abort", () => controller.error(request.signal.reason), { once: true });
        }
      }) : stream + "data: [DONE]\n\n";
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    });
    for (const genId of ["ordinary", "split"]) {
      const { id } = await stories.create("Moonlight");
      const source = (await stories.createNode(id, null, "Day", "Write.")).nodes[0]!;
      const cancel = new AbortController();
      let text = "";
      const result = await continueStory(id, {
        parentId: null, genId, expectedTextHash: sha256(source.text),
        alternative: { sourceId: source.id, tokenIndex: 0, alternativeIndex: 0, token: "The " }
      }, stories, settings, new PromptCacheRuntime(), admission, (delta) => {
        text += delta;
        if (stop) cancel.abort();
      }, cancel.signal, {
        tokenReader: { loadTokenProbabilities: async () => ({
          format: "1667-token-probabilities", schemaVersion: 1, textOffset: 0, requested: 1,
          steps: [{ token: "Day", logprob: -1, alternatives: [{ token: "The ", logprob: -0.5 }] }]
        }) }
      });
      assert.equal(result === null, stop);
      const saved = result ?? await commitNode(stories, settings, admission, id, {
        parentId: null, instruction: "Write.", genId, text, prefilled: true
      });
      const take = saved.nodes.find((node) => node.genId === genId)!;
      assert.ok(take.text.startsWith("The moonlight"));
      if (genId === "ordinary") assert.equal((await stories.loadReasoning(id, take.id)).text, thought);
      else assert.equal(take.reasoning, undefined);
      thought = "Follow the fixture-";
    }
    await stories.waitForMaintenance();
  });
}
