import assert from "node:assert/strict";
import { textHash } from "../client/api.js";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest } from "./provider-http-fixture.js";
import { sendSteps, setTokenRoute, step } from "./token-continuation-fixture.js";

providerTest("a token alternative prefills a sibling and places the new probabilities after the prefix", async (t) => {
  const model = await fakeModel(t, (_body, response) => {
    if (model.requests.length === 1) {
      sendSteps(response, "Café lights.", [
        step("Caf", "Tea"), step("�", "a", [195]), step("�", "b", [169]),
        step(" light", " glow"), step("s.", "ed."), step("", "extra")
      ]);
    } else {
      sendSteps(response, "ed. Café glowed.", [step("ed.", "s."), step(" Café glowed.", " Again.")]);
    }
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-choice-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Café");
  const write = (target: Parameters<typeof api.continueStory>[3], genId: string, onDelta = (_s: string) => {}) =>
    api.continueStory(id, "Show the street.", genId, target, onDelta, new AbortController().signal);
  const first = await write({ parentId: null }, "original");
  assert.ok(first);
  const original = first.payload.path[0]!;
  const record = await api.getTokenProbabilities(id, original.id);
  assert.equal(record.steps.map((item) => item.token).join(""), original.text);
  const index = record.steps.findIndex((item) => item.token === " light");
  const alternative = { sourceId: original.id, tokenIndex: index, alternativeIndex: 2, token: " glow" };
  const target = { parentId: null, expectedTextHash: await textHash(original.text), alternative };
  await assert.rejects(write({ ...target, expectedTextHash: "0".repeat(64) }, "stale"));
  await assert.rejects(write({ ...target, alternative: { ...alternative, token: "other" } }, "wrong"));
  await assert.rejects(write({ ...target, alternative: { ...alternative, tokenIndex: 1, token: "a" } }, "fragment"));
  await assert.rejects(write({ ...target, alternative: { ...alternative, tokenIndex: index + 2, token: "extra" } }, "empty"));
  await assert.rejects(write({ ...target, alternative: { ...alternative, alternativeIndex: 0, token: " light" } }, "sampled"));
  await setTokenRoute(api, model.baseUrl, "openai");
  await assert.rejects(write(target, "disabled"), /OpenAI/u);
  assert.equal(model.requests.length, 1);
  await setTokenRoute(api, model.baseUrl);
  let streamed = "";
  const second = await write(target, "sibling", (delta) => { streamed += delta; });
  assert.ok(second);
  assert.equal(model.requests.length, 2);
  const messages = model.requests[1]!.messages as { role: string; content: string }[];
  assert.deepEqual(messages.at(-1), { role: "assistant", content: "Café glow" });
  assert.ok(!JSON.stringify(messages).includes("lights."));
  const sibling = second.payload.path[0]!;
  assert.notEqual(sibling.id, original.id);
  assert.equal(sibling.parentId, null);
  assert.equal(sibling.text, "Café glowed. Café glowed.");
  assert.equal(streamed, sibling.text);
  assert.equal((await api.getTokenProbabilities(id, sibling.id)).textOffset, "Café glow".length);
  const [event] = await api.getGenerationRecords(id, sibling.id);
  assert.match(JSON.stringify(await api.getGenerationRecord(id, sibling.id, event!.id)), /Café glow/u);
  assert.equal((await api.switchLine(id, original.id)).path[0]!.text, original.text);
  assert.deepEqual(await api.getTokenProbabilities(id, original.id), record);
});

providerTest("a failed alternative leaves the line intact, and a retry keeps the writer's prefix", async (t) => {
  const model = await fakeModel(t, (_body, response) => {
    if (model.requests.length === 1) {
      sendSteps(response, " moon rose.", [step(" moon", " sun"), step(" rose.", " set.")]);
    } else if (model.requests.length === 2) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Invalid request." } }));
    } else if (model.requests.length === 3) {
      sendSteps(response, " ", [step(" ", " a")]);
    } else {
      sendSteps(response, " set.", [step(" set.", " rose.")]);
    }
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-retry-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Stars");
  const parent = (await api.createNode(id, { parentId: null, text: "Stars faded." })).path[0]!;
  const draft = (await api.createNode(id, { parentId: parent.id, text: "The" })).path[1]!;
  const first = await api.continueStory(id, "", "append", {
    appendTo: draft.id, expectedTextHash: await textHash(draft.text)
  }, () => {}, new AbortController().signal);
  const original = first!.payload.path[1]!;
  assert.equal(original.text, "The moon rose.");
  const oldLine = await api.createNode(id, { parentId: original.id, text: "Wolves howled." });
  const target = {
    parentId: parent.id, expectedTextHash: await textHash(original.text),
    alternative: { sourceId: original.id, tokenIndex: 0, alternativeIndex: 2, token: " sun" }
  };
  let streamed = "";
  const write = (genId: string) => api.continueStory(id, "", genId, target, (delta) => { streamed += delta; },
    new AbortController().signal);
  await assert.rejects(write("failed"));
  assert.equal(streamed, "");
  await assert.rejects(write("blank"));
  assert.equal(streamed, "");
  assert.deepEqual((await api.loadStory(id)).path, oldLine.path);
  const second = await write("retry");
  assert.ok(second);
  const messages = model.requests.at(-1)!.messages as { role: string; content: string }[];
  assert.deepEqual(messages.at(-1), { role: "assistant", content: "The sun" });
  assert.doesNotMatch(JSON.stringify(messages), /Wolves howled|moon rose/u);
  assert.equal(streamed, "The sun set.");
  assert.deepEqual(second.payload.path.map((part) => part.text), ["Stars faded.", streamed]);
  assert.equal(second.payload.path[1]!.parentId, parent.id);
  const previous = await api.switchLine(id, original.id);
  assert.deepEqual(previous.path.map((part) => part.text), ["Stars faded.", "The moon rose.", "Wolves howled."]);
});
