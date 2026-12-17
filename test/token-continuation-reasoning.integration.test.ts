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
import { renderTemplate, sendSteps, setTokenRoute, step } from "./token-continuation-fixture.js";

providerTest("KoboldCpp keeps prose choices when the thought or a removed stop quotes the prose", async (t) => {
  const cases: {
    name: string; opening?: string; closing?: string[]; before?: string; thought?: string;
    prose?: string; samples?: string[]; append?: boolean;
  }[] = [
    { name: "plain" },
    { name: "trailing", prose: "Moon rose." },
    { name: "trailing-break", prose: "Moon rose.\n" },
    { name: "repeated", samples: ["Moon", "\n", "Moon"] },
    { name: "partial", prose: "Moon.", samples: ["Moon", ".\n", "Chapter"] },
    { name: "split", thought: "Try 灯Moon" },
    { name: "inkling", opening: "<|content_thinking|>", closing: ["<|end_message|>", "<|message_model|>", "<|content_text|>"] },
    { name: "leading", before: "\n" },
    { name: "line-break", before: "\n", closing: ["</think>\n"], prose: "\nMoon" },
    { name: "muse", opening: " to=self<|message|>", closing: ["<|eom|>", "<|start|>", "assistant", " to=user", "<|message|>"] },
    { name: "trim", prose: "\n\nMoon.", samples: ["\n\n", "Moon", '."'] },
    { name: "append", prose: "\n\nMoon.", samples: ["\n\n", "Moon", '."'], append: true },
    { name: "ambiguous", before: "\n", prose: "\n.", samples: ["\n", '."'], append: true }
  ];
  let scenario = cases[0]!;
  const model = await fakeModel(t, (_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const {
      opening = "<think>", closing = ["</think>"], before, thought = "Try Moon", prose = "Moon", samples = ["Moon"]
    } = scenario;
    const choices = scenario.name.startsWith("trailing") ? [
      { delta: { content: prose.trimEnd() } },
      { delta: { reasoning_content: "\n" } },
      ...(prose.endsWith("\n") ? [{ delta: { content: "\n" } }] : []),
      { delta: { content: "" }, logprobs: { content: [
        step("Moon", "Sun"), step(" rose.", " set."), step("<|channel>", ""), step("thought", ""),
        step("\n", " "), step("<channel|>", ""), ...(prose.endsWith("\n") ? [step("\n", " ")] : [])
      ] } }
    ] : [
      ...(before ? [{ delta: { content: before } }] : []),
      { delta: { reasoning_content: thought } },
      { delta: { content: prose.slice(0, -1) } },
      { delta: { content: "" }, logprobs: { content: [
        ...(before ? [step(before, " ")] : []),
        step(opening, ""), step("Try ", "Pick "),
        // KoboldCpp drops incomplete UTF-8 bytes from each probability entry.
        ...(thought.includes("灯") ? [step("", "", []), step("", "", [])] : []),
        step("Moon", "Star"), ...closing.map((token) => step(token, " ")),
        ...samples.map((token, index) => step(token, index === samples.indexOf("Moon") ? "Sun" : "Sky"))
      ] } },
      { delta: { content: prose.slice(-1) } }
    ];
    for (const choice of choices) response.write("data: " + JSON.stringify({ choices: [choice] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-batch-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl, "koboldcpp", ["\nMoon", "\nChapter", '"']);
  for (scenario of cases) {
    const { id } = await api.createStory("Moonlight");
    const draft = scenario.append ? (await api.createNode(id, { parentId: null, text: "Sky" })).path[0]! : null;
    const target = draft ? { appendTo: draft.id, expectedTextHash: sha256(draft.text) } : { parentId: null };
    const result = await api.continueStory(id, "", "batch-" + scenario.name, target, () => {}, new AbortController().signal);
    const take = result!.payload.path[0]!;
    const prose = (scenario.before ?? "") + (scenario.prose ?? "Moon");
    assert.equal(take.text, draft ? draft.text + prose : prose.trim(), scenario.name);
    if (scenario.name === "ambiguous") {
      assert.equal(take.tokenProbabilities, undefined);
      continue;
    }
    const { steps, textOffset } = await api.getTokenProbabilities(id, take.id);
    const moon = steps.find((entry) => entry.token === "Moon")!;
    assert.equal(moon.alternatives[2]!.token, "Sun", scenario.name);
    assert.equal(steps.filter((entry) => entry.token === "Moon").length, 1);
    const prefix = steps.slice(0, steps.indexOf(moon)).map((entry) => entry.token).join("");
    assert.equal(textOffset + prefix.length, take.text.indexOf("Moon"));
    if (scenario.name === "partial") assert.equal(steps.at(-1)!.token, ".");
    if (scenario.name.startsWith("trailing")) assert.deepEqual(steps.map((entry) => entry.token), ["Moon", " rose."]);
  }
});

providerTest("a partial stop preserves the space owned by an appended token after switching models", async (t) => {
  const model = await fakeModel(t, (body, response) => {
    if (body.continue_final_message) {
      const messages = body.messages as { role: string; content: string }[];
      assert.deepEqual(messages.at(-1), { role: "assistant", content: "A sun" });
      return sendSteps(response, " rose.", [step(" rose.", " set.")]);
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const choices = [
      { delta: { reasoning_content: "Night" } },
      { delta: { content: " moon rose." } },
      { delta: { content: "" }, logprobs: { content: [
        step("Night", "Day"), step("</think>", " "), step(" moon", " sun"), step(" rose", " set"), step('."', "!")
      ] } }
    ];
    for (const choice of choices) response.write("data: " + JSON.stringify({ choices: [choice] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  }, renderTemplate);
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-space-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl, "koboldcpp", ['"']);
  const { id } = await api.createStory("Moonlight");
  const draft = (await api.createNode(id, { parentId: null, text: "A" })).path[0]!;
  const first = await api.continueStory(id, "", "append", {
    appendTo: draft.id, expectedTextHash: sha256(draft.text)
  }, () => {}, new AbortController().signal);
  const original = first!.payload.path[0]!;
  assert.equal(original.text, "A moon rose.");
  const record = await api.getTokenProbabilities(id, original.id);
  assert.equal(record.textOffset, 1);
  assert.equal(record.steps[0]!.token, " moon");
  await setTokenRoute(api, model.baseUrl);
  const next = await api.continueStory(id, "", "sibling", {
    parentId: null, expectedTextHash: sha256(original.text),
    alternative: { sourceId: original.id, tokenIndex: 0, alternativeIndex: 2, token: " sun" }
  }, () => {}, new AbortController().signal);
  assert.equal(next!.payload.path[0]!.text, "A sun rose.");
});

for (const { prefix, token, listed, legacy } of [
  { prefix: "😀", token: " Moon", listed: true },
  { prefix: "😀", token: " Moon", listed: false },
  { prefix: "🙂", token: " 🙂", listed: true },
  { prefix: "😀", token: " Moon", listed: true, legacy: true }
]) {
  const label = listed ? "listed" : "unlisted";
  const source = legacy ? "A record with empty steps" : "KoboldCpp";
  providerTest(`${source} keeps the ${label} sample after split bytes in ${prefix + token}`, async (t) => {
    const model = await fakeModel(t, (body, response) => {
      if (body.continue_final_message) return sendSteps(response, " set.", [step(" set.", " rose.")]);
      const sample = step(token, " Sun");
      if (!listed) {
        sample.logprob = -2;
        sample.top_logprobs = [
          { token: " Star", logprob: -0.9 }, { token: " Sky", logprob: -1.3 }, { token: " Sun", logprob: -1.8 }
        ];
      }
      const steps = [step("", "", []), step("", "", []), sample];
      // Reproduce the older record through an incremental response that
      // keeps the empty entries, including one before the final quote.
      if (legacy) return sendSteps(response, prefix + token + ' rose."', [
        ...steps, step(" rose.", " set."), step("", ""), step('"', "She")
      ]);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const choices = [
        { delta: { content: prefix + token } },
        { delta: { content: "" }, logprobs: { content: steps } },
        { delta: {}, finish_reason: "length" }
      ];
      for (const choice of choices) response.write("data: " + JSON.stringify({ choices: [choice] }) + "\n\n");
      response.end("data: [DONE]\n\n");
    }, renderTemplate);
    const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-bytes-");
    const attach = await attachHttpServer(base);
    t.after(() => attach.dispose());
    const api = createApi(base, undefined, attach);
    await setTokenRoute(api, model.baseUrl, "koboldcpp");
    const { id } = await api.createStory("Moonlight");
    const first = await api.continueStory(id, "", "bytes", { parentId: null }, () => {}, new AbortController().signal);
    const take = first!.payload.path[0]!;
    const record = await api.getTokenProbabilities(id, take.id);
    assert.equal(record.textOffset, prefix.length);
    const tokenIndex = record.steps.findIndex((entry) => entry.token === token);
    await setTokenRoute(api, model.baseUrl);
    if (legacy) {
      assert.equal(tokenIndex, 2);
      await assert.rejects(api.continueStory(id, "", "ambiguous", {
        parentId: null, expectedTextHash: sha256(take.text),
        alternative: { sourceId: take.id, tokenIndex: 5, alternativeIndex: 2, token: "She" }
      }, () => {}, new AbortController().signal), /complete alternative/u);
    }
    const next = await api.continueStory(id, "", "sibling", {
      parentId: null, expectedTextHash: sha256(take.text),
      alternative: { sourceId: take.id, tokenIndex, alternativeIndex: 2, token: " Sun" }
    }, () => {}, new AbortController().signal);
    assert.equal(next!.payload.path[0]!.text, prefix + " Sun set.");
  });
}

providerTest("a buffered llama.cpp thought marker leaves the first prose word selectable", async (t) => {
  const model = await fakeModel(t, (body, response) => {
    if (body.with_pieces) {
      assert.deepEqual(body.content, [818]);
      response.writeHead(200, { "content-type": "application/json" });
      return void response.end(JSON.stringify({ tokens: [{ id: 818, piece: "The" }] }));
    }
    if (body.continue_final_message) return sendSteps(response, " star rose.", [step(" star rose.", " comet fell.")]);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const marker = { ...step("", "", []), id: 100, top_logprobs: [{ id: 100, token: "<|channel>", logprob: -0.5 }] };
    const first = { ...step("The", "A"), id: 818, top_logprobs: [{ id: 42, token: "A", logprob: -0.1 }] };
    const choices = [
      { delta: { role: "assistant", content: null }, logprobs: { content: [marker] } },
      { delta: { reasoning_content: "Pick the moon." } },
      { delta: { content: "The" }, logprobs: { content: [first] } },
      { delta: { content: " moon rose." }, logprobs: { content: [step(" moon rose.", " sun set.")] } }
    ];
    for (const choice of choices) response.write("data: " + JSON.stringify({ choices: [choice] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  }, renderTemplate);
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-marker-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl, "llama-cpp", ["<|channel>thought\n<channel|>"]);
  const { id } = await api.createStory("Moonlight");
  const first = await api.continueStory(id, "", "marker", { parentId: null }, () => {}, new AbortController().signal);
  const take = first!.payload.path[0]!;
  const record = await api.getTokenProbabilities(id, take.id);
  const tokenIndex = record.steps.findIndex((entry) => entry.token === "The");
  const next = await api.continueStory(id, "", "sibling", {
    parentId: null, expectedTextHash: sha256(take.text),
    alternative: { sourceId: take.id, tokenIndex, alternativeIndex: 0, token: "A" }
  }, () => {}, new AbortController().signal);
  assert.equal(next!.payload.path[0]!.text, "A star rose.");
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
