import assert from "node:assert/strict";
import { textHash } from "../client/api.js";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream } from "./provider-http-fixture.js";

providerTest("Fact State proposals read one selected take and verify each quote without changing the story", async (t) => {
  const prose = "Mira dropped the key.\nThe gate swung open.";
  const reply = [
    { fact: 1, quote: "Mira dropped the key!", text: "Wrong punctuation." },
    { fact: 1, quote: "Mira dropped the key.", text: "Mira no longer has the key." },
    { fact: 1, quote: "the key", text: "Duplicate." },
    { fact: 2, quote: "", text: "Empty quote." },
    { fact: 2, quote: "   ", text: "Only spaces." },
    { fact: 2, quote: "The gate swung open.", text: "The gate is shut." },
    { fact: 2, quote: "The gate swung open.", text: "The gate is open." },
    { fact: 3, quote: "Mira", text: "Unknown Fact." }
  ];
  const model = await fakeModel(t, (_body, response) => {
    stream(response, [model.requests.length === 1 ? prose : JSON.stringify(reply)]);
  });
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), temperature: 0.9 }, "1667-proposals-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("The key");
  const root = (await api.createNode(id, { parentId: null, text: "Earlier prose." })).path[0]!.id;
  const sibling = (await api.createNode(id, { parentId: root, text: "Other line." })).path.at(-1)!.id;
  const fact = (await api.createFact(id, { name: "Mira", text: "Mira seeks a key." })).facts[0]!;
  await api.createFactState!(id, fact.id, { anchorPartId: root, text: "Mira holds the key." });
  await api.createFactState!(id, fact.id, { anchorPartId: sibling, text: "Mira is dead." });
  const ended = (await api.createFact(id, { text: "The guard is awake." })).facts.at(-1)!;
  await api.createFactState!(id, ended.id, { anchorPartId: root, ends: true });
  await api.createFact(id, { text: "The bridge is gone.", anchorPartId: sibling });
  await api.createFact(id, { name: "Gate", text: "The gate is shut.", activation: "keyed", keys: ["never matched"] });

  const genId = "key-generation";
  const result = await api.continueStory(id, "Write the next scene.", genId, { parentId: root },
    () => {}, new AbortController().signal);
  assert.ok(result);
  const take = result.payload.path.at(-1)!;
  const partId = take.id;
  const input = {
    storyId: id, partId, genId, expectedTextHash: await textHash(take.text),
    expectedAggregateVersion: result.payload.aggregateVersion!
  };
  const before = await api.loadStory(id);
  const proposals = await api.suggestFactStates!(input);
  assert.equal(model.requests.length, 2);
  const request = model.requests[1]!;
  const prompt = (request.messages as { content: string }[]).map((message) => message.content).join("\n");
  assert.ok(prompt.includes(prose));
  assert.match(prompt, /Mira holds the key\./u);
  assert.match(prompt, /The gate is shut\./u);
  assert.doesNotMatch(prompt, /seeks|dead|guard|bridge|Earlier prose|Other line|Write coherent|Write the next scene/u);
  assert.equal(request.temperature, 0.2);
  assert.deepEqual(proposals.map(({ factId, quote, text }) => ({ factId, quote, text })), [
    { factId: fact.id, quote: "Mira dropped the key.", text: "Mira no longer has the key." },
    { factId: before.facts.at(-1)!.id, quote: "The gate swung open.", text: "The gate is open." }
  ]);
  assert.deepEqual(await api.loadStory(id), before);
  await api.patchFact(id, fact.id, { name: "Lina" });
  await assert.rejects(api.suggestFactStates!(input), /changed/u);
  assert.equal(model.requests.length, 2);
  await api.switchLine(id, sibling);
  await assert.rejects(api.suggestFactStates!(input));
  await api.switchLine(id, partId);
  const edited = await api.editNode(id, take, { text: "Mira kept the key." });
  assert.equal(edited.path.at(-1)!.genId, genId);
  await assert.rejects(api.suggestFactStates!({
    ...input, expectedAggregateVersion: edited.aggregateVersion!
  }), /changed/u);
  assert.equal(model.requests.length, 2);
});

providerTest("no active Fact skips inference and a malformed proposal list leaves the take intact", async (t) => {
  const model = await fakeModel(t, (_body, response) => {
    stream(response, [model.requests.length === 1 ? "The gate opened." : '[{"fact":1,']);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-proposals-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("The gate");
  const genId = "gate-generation";
  const result = await api.continueStory(id, "", genId, { parentId: null }, () => {}, new AbortController().signal);
  assert.ok(result);
  const take = result.payload.path[0]!;
  const input = {
    storyId: id, partId: take.id, genId, expectedTextHash: await textHash(take.text),
    expectedAggregateVersion: result.payload.aggregateVersion!
  };
  assert.deepEqual(await api.suggestFactStates!(input), []);
  assert.equal(model.requests.length, 1);
  await api.createFact(id, { text: "The gate is shut." });
  const before = await api.loadStory(id);
  await assert.rejects(api.suggestFactStates!({
    ...input, expectedAggregateVersion: before.aggregateVersion!
  }), /invalid list of Fact State changes/u);
  assert.equal(model.requests.length, 2);
  assert.deepEqual(await api.loadStory(id), before);
  const anchored = await api.createFactState!(id, before.facts[0]!.id, { anchorPartId: take.id, text: "The gate is open." });
  assert.deepEqual(await api.suggestFactStates!({
    ...input, expectedAggregateVersion: anchored.aggregateVersion!
  }), []);
  assert.equal(model.requests.length, 2);
});
