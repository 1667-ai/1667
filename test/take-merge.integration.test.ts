import assert from "node:assert/strict";
import { once } from "node:events";
import { textHash } from "../client/api.js";
import { copyStoryLine, pasteRequest } from "../client/story-line-copy.js";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { connectedState, createActionsForStore, storeOpenOn, toasts, waitFor } from "./web-story-fixtures.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream } from "./provider-http-fixture.js";

const comparison = {
  events: "A hides the key. B gives it away.",
  tone: "A is tense. B is hopeful.",
  facts: "Only B identifies the thief."
};

providerTest("compare the complete sibling takes without writing, then merge and resolve both source revisions", async (t) => {
  const model = await fakeModel(t, (body, response) => {
    const prompt = JSON.stringify(body.messages);
    stream(response, [prompt.includes("Compare Take A") ? JSON.stringify(comparison) : "The keeper chose the thief."]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-take-merge-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const parent = await api.createNode(id, { parentId: null, text: "The keeper found the key." });
  const parentId = parent.path[0]!.id;
  const facts = await api.createFact(id, { text: "The key is brass." });
  const a = (await api.createNode(id, { parentId, text: "Night fell. ".repeat(42) + "She hid the key." })).path.at(-1)!;
  await api.createNode(id, { parentId: a.id, text: "Unrelated sequel." });
  const b = (await api.createNode(id, { parentId, text: "She gave the key to Tom, the thief." })).path.at(-1)!;
  await api.createFactState!(id, facts.facts[0]!.id, { anchorPartId: b.id, text: "Tom now has the key." });
  const pair = { takeA: a.id, takeB: b.id };
  const signal = new AbortController().signal;
  const before = await api.loadStory(id);
  assert.deepEqual(await api.compareTakes(id, pair, signal, before.aggregateVersion), comparison);
  assert.deepEqual((await api.loadStory(id)).aggregateVersion, before.aggregateVersion);
  const instruction = "Use the mood of A and the ending of B.";
  const result = await api.continueStory(id, instruction, "merge-1",
    { parentId, merge: { ...pair, mode: "merge" } }, () => {}, signal, {}, [], before.aggregateVersion);
  assert.ok(result);
  assert.equal(model.requests.length, 2);
  for (const request of model.requests) {
    const prompt = JSON.stringify(request.messages);
    assert.ok(prompt.includes(a.text) && prompt.includes(b.text));
    assert.match(prompt, /The key is brass/);
    assert.doesNotMatch(prompt, /Unrelated sequel/);
  }
  assert.match(JSON.stringify(model.requests[0]!.messages), /Tom now has the key/);
  assert.doesNotMatch(JSON.stringify(model.requests[1]!.messages), /Tom now has the key/);
  assert.match(JSON.stringify(model.requests[1]!.messages), /keeper found the key.*mood of A/);
  const saved = result.payload.path.at(-1)!;
  assert.equal(saved.parentId, parentId);
  assert.equal(saved.instruction, instruction);
  assert.equal(saved.text, "The keeper chose the thief.");
  await assert.rejects(api.continueStory(id, saved.instruction, "merge-token", {
    parentId, expectedTextHash: await textHash(saved.text),
    alternative: { sourceId: saved.id, tokenIndex: 0, alternativeIndex: 1, token: "A" }
  }, () => {}, signal), /Merge takes/);
  assert.equal(result.payload.nodes.filter((part) => part.parentId === parentId).length, 3);
  assert.equal((await api.getTakeLine(id, a.id)).parts.at(-1)?.text, a.text);
  assert.equal((await api.getTakeLine(id, b.id)).parts.at(-1)?.text, b.text);
  await api.editNode(id, b, { text: "She kept the key." });
  const [record] = await api.getGenerationRecords(id, saved.id);
  const detail = await api.getGenerationRecord(id, saved.id, record!.id);
  const sources = detail.prompt.entries.flatMap((entry) => entry.source === "revisions" ? entry.parts : []);
  assert.deepEqual(sources.slice(-2).map((part) => [part.nodeId, part.text]), [[a.id, a.text], [b.id, b.text]]);
  assert.match(sources.at(-2)!.instruction, /Take A/);
  assert.match(sources.at(-1)!.instruction, /Take B/);

  const edited = await api.createNode(id, {
    sourceNodeId: saved.id, instruction, expectedTextHash: await textHash(saved.text), text: "She chose Tom."
  });
  const copy = edited.path.at(-1)!;
  const store = storeOpenOn(await api.loadStory(id), copy.id);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { part, story } } = createActionsForStore(store);
  part.run("retake", copy.id);
  assert.match(toasts(store).join(), /Choose Merge takes/);
  const revised = await api.editNode(id, copy, { instruction: "Describe the shore." });
  story.adoptPayload(id, revised);
  part.run("retake", copy.id);
  await waitFor(() => model.requests.length === 3 && store.get().generation.kind === "idle");
  assert.match(JSON.stringify(model.requests[2]!.messages), /Describe the shore/);
});

providerTest("restoring the instruction words does not restore a copied merge", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, ["The keeper chose the thief."]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-copy-merge-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("North Light");
  const parentId = (await api.createNode(id, { parentId: null, text: "The keeper waited." })).path[0]!.id;
  const takeA = (await api.createNode(id, { parentId, text: "A." })).path[1]!.id;
  const second = await api.createNode(id, { parentId, text: "B." });
  const instruction = "Use both directions.";
  const merged = await api.continueStory(id, instruction, "merge-1",
    { parentId, merge: { takeA, takeB: second.path[1]!.id, mode: "merge" } },
    () => {}, new AbortController().signal, {}, [], second.aggregateVersion);
  assert.ok(merged);
  const clip = copyStoryLine(merged.payload, parentId);
  assert.ok(clip);
  const edited = await api.editNode(id, merged.payload.path[1]!, { instruction: "Describe the shore." });
  await api.editNode(id, edited.path[1]!, { instruction });
  const target = await api.createNode(id, { parentId: null, text: "Elsewhere." });
  await assert.rejects(api.pasteStoryLine(id, target.path[0]!.id, await pasteRequest(clip)), /changed since it was copied/);
});

providerTest("synthesis accepts roots and refuses stale comparisons, duplicates, unrelated takes and missing directions before billing", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, ["A third beginning."]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-take-synthesis-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("Roots");
  const first = await api.createNode(id, { parentId: null, text: "A ship arrived." });
  const takeA = first.path[0]!.id;
  const child = (await api.createNode(id, { parentId: takeA, text: "It sank." })).path.at(-1)!.id;
  const second = await api.createNode(id, { parentId: null, text: "A train departed." });
  const takeB = second.path[0]!.id;
  const signal = new AbortController().signal;
  const pair = { takeA, takeB };
  await assert.rejects(api.compareTakes(id, pair, signal, first.aggregateVersion), /changed/i);
  await assert.rejects(api.compareTakes(id, { takeA, takeB: takeA }, signal, second.aggregateVersion), /different/i);
  await assert.rejects(api.continueStory(id, "", "unreviewed",
    { parentId: null, merge: { ...pair, mode: "synthesize" } }, () => {}, signal), /story revision/i);
  for (const [index, target] of ([
    { parentId: null, merge: { takeA, takeB: child, mode: "synthesize" } },
    { parentId: takeA, merge: { ...pair, mode: "synthesize" } },
    { parentId: null, merge: { ...pair, mode: "merge" } }
  ] as const).entries()) {
    await assert.rejects(api.continueStory(id, "", "invalid-" + index, target, () => {}, signal, {}, [],
      second.aggregateVersion), /sibling|parent|instruction/i);
  }
  assert.equal(model.requests.length, 0);
  const result = await api.continueStory(id, "", "synthesis",
    { parentId: null, merge: { ...pair, mode: "synthesize" } }, () => {}, signal, {}, [], second.aggregateVersion);
  assert.ok(result);
  assert.match(JSON.stringify(model.requests[0]!.messages), /synthesize/i);
  assert.equal(result.payload.path.length, 1);
  assert.equal(result.payload.path[0]!.text, "A third beginning.");
  assert.equal(result.payload.nodes.filter((part) => part.parentId === null).length, 3);
});

providerTest("a refused merge preserves the pair and direction for a retry without a second comparison", async (t) => {
  let requests = 0;
  const model = await fakeModel(t, (_, response) => {
    requests++;
    if (requests === 1) stream(response, [JSON.stringify(comparison)]);
    else if (requests === 2) response.writeHead(400).end();
    else stream(response, ["The farewell."]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-retry-merge-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  await api.createNode(id, { parentId: null, text: "The keeper waved." });
  const before = await api.createNode(id, { parentId: null, text: "The boat sailed." });
  const store = storeOpenOn(before, before.path[0]!.id);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Start with the boat." });
  await takeMerge.run("compare");
  await takeMerge.run("write");
  assert.equal(requests, 2, toasts(store).join());
  assert.equal(store.get().takeMerge?.instruction, "Start with the boat.");
  assert.deepEqual(store.get().takeMerge?.comparison, comparison);
  await takeMerge.run("write");
  assert.equal(requests, 3, store.get().takeMerge?.error ?? toasts(store).join());
  assert.equal((await api.loadStory(id)).path[0]!.text, "The farewell.");
});

providerTest("oversized source prose prevents comparison and generation without a provider request", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, ["Unexpected request."]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-merge-size-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const a = await api.createNode(id, { parentId: null, text: "The tide rose. ".repeat(2000) });
  const b = await api.createNode(id, { parentId: null, text: "The tide went out." });
  const pair = { takeA: a.path[0]!.id, takeB: b.path[0]!.id };
  const signal = new AbortController().signal;
  await assert.rejects(api.compareTakes(id, pair, signal, b.aggregateVersion), /context window/);
  await assert.rejects(api.continueStory(id, "Combine both tides.", "too-big",
    { parentId: null, merge: { ...pair, mode: "merge" } }, () => {}, signal, {}, [], b.aggregateVersion), /context window/);
  assert.equal(model.requests.length, 0);
});

providerTest("a merge must fit the shared history and both takes together", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, ["Unexpected request."]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-merge-context-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const parentId = (await api.createNode(id, { parentId: null, text: "History. ".repeat(1200) })).path[0]!.id;
  const takeA = (await api.createNode(id, { parentId, text: "The sun. ".repeat(500) })).path.at(-1)!.id;
  const second = await api.createNode(id, { parentId, text: "The sea. ".repeat(500) });
  const takeB = second.path.at(-1)!.id;
  await assert.rejects(api.continueStory(id, "Combine them.", "over-budget",
    { parentId, merge: { takeA, takeB, mode: "merge" } }, () => {}, new AbortController().signal,
    {}, [], second.aggregateVersion), /context window/);
  assert.equal(model.requests.length, 0);
});

providerTest("a long take cannot exclude the direction or the other take from Fact activation", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, ["The sea."]));
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), contextWindow: null }, "1667-merge-facts-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  await api.createFact(id, { activation: "keyed", keys: ["keeper"], text: "She has the key." });
  await api.createFact(id, { activation: "keyed", keys: ["boat"], text: "The hull is red." });
  const takeA = (await api.createNode(id, { parentId: null, text: "The keeper waited." })).path[0]!.id;
  const draft = "Deep water. ".repeat(1800) + "The tide rose.";
  const second = await api.createNode(id, { parentId: null, text: draft });
  const takeB = second.path[0]!.id;
  const target = { parentId: null, merge: { takeA, takeB, mode: "merge" } } as const;
  const signal = new AbortController().signal;
  await assert.rejects(api.continueStory(id, "a".repeat(65_500), "long-instruction", target,
    () => {}, signal, {}, [], second.aggregateVersion), /Generation Record/);
  assert.equal(model.requests.length, 0);
  const refreshed = await api.loadStory(id);
  await api.continueStory(id, "Bring back the boat.", "fact-scan",
    target, () => {}, signal, {}, [], refreshed.aggregateVersion);
  const prompt = JSON.stringify(model.requests[0]!.messages);
  assert.match(prompt, /She has the key/);
  assert.match(prompt, /The hull is red/);
  assert.ok(prompt.includes(draft));
});

providerTest("stopping synthesis keeps the partial passage and both source revisions", async (t) => {
  const model = await fakeModel(t, async (_, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const choices = [{ delta: { content: "She pocketed the key." }, finish_reason: null }];
    response.write("data: " + JSON.stringify({ choices }) + "\n\n");
    await once(response, "close");
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-stop-merge-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const a = await api.createNode(id, { parentId: null, text: "She took the key." });
  const b = await api.createNode(id, { parentId: null, text: "She reached for her pocket." });
  const takeA = a.path[0]!.id;
  const takeB = b.path[0]!.id;
  const genId = "stop-synthesis";
  const controller = new AbortController();
  let text = "";
  const result = await api.continueStory(id, "", genId, { parentId: null, merge: { takeA, takeB, mode: "synthesize" } },
    (delta) => { text += delta; controller.abort(); }, controller.signal, {}, [], b.aggregateVersion);
  assert.equal(result, null);
  await assert.rejects(api.createNode(id, { parentId: null, text, genId: "lost", mergeInstruction: true }), /stopped merge/);
  await assert.rejects(api.createNode(id, { parentId: takeA, text, genId, mergeInstruction: true }), /same parent/);
  await assert.rejects(api.createNode(id, { parentId: null, text: text.slice(0, -4), genId, mergeInstruction: true }),
    /source revisions/);
  const saved = await api.createNode(id, { parentId: null, text, genId, mergeInstruction: true });
  const part = saved.path[0]!;
  assert.equal(part.mergeInstruction, true);
  assert.equal(part.text, "She pocketed the key.");
  assert.match(part.instruction, /Synthesize/);
  const [record] = await api.getGenerationRecords(id, part.id);
  const detail = await api.getGenerationRecord(id, part.id, record!.id);
  assert.deepEqual(detail.prompt.entries.flatMap((entry) =>
    entry.source === "revisions" ? entry.parts.map((source) => source.nodeId) : []), [takeA, takeB]);
});

providerTest("a concurrent edit to the inactive take invalidates the comparison before another model call", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, [JSON.stringify(comparison)]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-stale-merge-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const other = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const first = await api.createNode(id, { parentId: null, text: "She took the key." });
  const second = await api.createNode(id, { parentId: null, text: "He refused." });
  const store = storeOpenOn(second, second.path[0]!.id);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Keep both reactions." });
  await takeMerge.run("compare");
  await other.loadStory(id);
  await other.editNode(id, first.path[0]!, { text: "She threw the key into the sea." });
  // A background read refreshes the transport's cache during admission.
  const settings = api.getSettings;
  api.getSettings = async () => {
    await api.loadStory(id);
    return settings();
  };
  await takeMerge.run("write");
  assert.match(store.get().takeMerge?.error ?? "", /changed/i);
  assert.equal(store.get().takeMerge?.instruction, "Keep both reactions.");
  assert.equal(store.get().takeMerge?.comparison, undefined);
  await takeMerge.run("write");
  assert.equal(model.requests.length, 1);
});

providerTest("comparison drops low priority Facts before rejecting complete passages", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, [JSON.stringify(comparison)]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-compare-budget-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const a = await api.createNode(id, { parentId: null, text: "The keeper waved." });
  const b = await api.createNode(id, { parentId: null, text: "The boat sailed." });
  await api.createFact(id, { text: "The boat is green." });
  const reviewed = await api.createFact(id, { text: "雪".repeat(3000), priority: "low" });
  await api.compareTakes(id, { takeA: a.path[0]!.id, takeB: b.path[0]!.id }, new AbortController().signal, reviewed.aggregateVersion);
  const prompt = JSON.stringify(model.requests[0]!.messages);
  assert.match(prompt, /The keeper waved.*The boat is green.*The boat sailed.*The boat is green/);
  assert.doesNotMatch(prompt, /雪/);
});
