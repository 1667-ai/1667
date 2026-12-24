import assert from "node:assert/strict";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { sha256 } from "../server/story-format.js";
import { createDurableMutationId } from "../shared/durable-mutation-id.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest } from "./provider-http-fixture.js";

async function configure(api: ReturnType<typeof createApi>, baseUrl: string, enabled = true) {
  const view = await api.getSettings();
  assert.ok(view.editable);
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    mutationId, expectedStateGeneration: view.stateGeneration, transportOperationId: `fixture:${mutationId}`,
    document: { ...view.document, concepts: { enabled, url: baseUrl + "/v1/concepts" } }
  });
}

providerTest("concept tags require consent, follow prose and travel with Open Loom takes", async t => {
  let malformed = false;
  const endpoint = await fakeModel(t, (body, response) => {
    const data = (body.input as string[]).map((text, index) => ({
      index, concepts: [
        { id: 7, label: text.includes("bell") ? "bells" : "weather", score: 0.96, category: "semantic" },
        { id: 1, label: "the", score: 0.99, category: "lexical" }
      ]
    }));
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      model: "uce-gemma", revision: "fixture", data: malformed ? [] : data.reverse()
    }));
  });
  const base = await currentDataFormatTestApp(t, modelSettings(endpoint.baseUrl), "1667-concepts-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const root = await api.createNode(id, { parentId: null, text: "Rain.\n\nA bell.", instruction: "private" });
  const parentId = root.path[0]!.id;
  const other = await api.createNode(id, { parentId, text: "Other take." });
  const story = await api.createNode(id, { parentId, text: "Wind." });
  const signal = new AbortController().signal;
  const analyze = (scope: "part" | "line" | "story" | "saved") =>
    api.storyConcepts!(id, scope, scope === "part" ? parentId : undefined, signal, story.aggregateVersion);
  assert.equal((await analyze("saved")).enabled, false);
  await assert.rejects(analyze("line"), /enable/i);
  await configure(api, endpoint.baseUrl, false);
  await assert.rejects(analyze("part"), /enable/i);
  await configure(api, endpoint.baseUrl);
  assert.equal((await analyze("saved")).enabled, true);
  assert.equal(endpoint.requests.length, 0);
  const part = await analyze("part");
  assert.deepEqual(part.passages.map(p => p.labels), [["weather"], ["bells"]]);
  assert.deepEqual(endpoint.requests[0], { model: "uce-gemma", mode: "whole", input: ["Rain.", "A bell."] });
  const line = await analyze("line");
  assert.deepEqual(endpoint.requests[1]!.input, ["Rain.", "A bell.", "Wind."]);
  assert.equal(line.passages.length, 3);
  assert.deepEqual((await api.loadStory(id)).aggregateVersion, story.aggregateVersion);
  malformed = true;
  await assert.rejects(analyze("story"), { code: "provider_failure", status: 502 });
  assert.deepEqual(await analyze("saved"), line);
  malformed = false;
  assert.equal((await analyze("story")).passages.length, 4);
  await api.storyConcepts!(id, "part", other.path.at(-1)!.id, signal, story.aggregateVersion);
  assert.deepEqual(endpoint.requests.at(-1)?.input, ["Other take."]);
  await configure(api, endpoint.baseUrl, false);
  const { jsonText } = await api.exportOpenLoom(id);
  assert.doesNotMatch(jsonText, /127\.0\.0\.1/);
  const doc = JSON.parse(jsonText);
  assert.equal(doc.version, "2.0");
  assert.equal(doc.trees[0].nodes[parentId].extensions["ai.1667"].concepts.passages[1].concepts[0].score, 0.96);
  const imported = (await api.importOpenLoom(jsonText)).payload;
  const saved = () => api.storyConcepts!(imported.id, "saved", undefined, signal, imported.aggregateVersion);
  const copy = await saved();
  assert.equal(copy.enabled, false);
  assert.equal(copy.passages.length, 4);
  assert.equal(copy.passages[0]!.partId, imported.path[0]!.id);
  assert.equal((await api.exportOpenLoom(imported.id)).jsonText, jsonText);
  const edited = await api.editNode(imported.id, imported.path[0]!, { text: "Silence." });
  const refreshed = await api.storyConcepts!(edited.id, "saved", undefined, signal, edited.aggregateVersion);
  assert.equal(refreshed.passages.length, 2);
  assert.doesNotMatch((await api.exportOpenLoom(edited.id)).jsonText, /"bells"/);
  assert.equal(endpoint.requests.length, 5);
});

providerTest("long 2.1 takes keep Unicode offsets and bookmarks across batches and reject stale scans", async t => {
  let failSecond = true;
  let duringBatch: (() => Promise<unknown>) | undefined;
  const endpoint = await fakeModel(t, async (body, response) => {
    const input = body.input as string[];
    await duringBatch?.();
    if (failSecond && input.length < 32) {
      response.writeHead(500).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      model: "uce-gemma", revision: "fixture",
      data: input.map((_, index) => ({ index, concepts: [{ id: 8, label: "Moon", score: 0.97, category: "semantic" }] }))
    }));
  });
  const base = await currentDataFormatTestApp(t, modelSettings(endpoint.baseUrl), "1667-concepts-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await configure(api, endpoint.baseUrl);
  const text = "a".repeat(1599) + "🌙 above\r\n\r\n" + "Lunar night.\n\n".repeat(40);
  const input = {
    format: "open-loom", version: "2.1",
    trees: [{
      id: "tree", title: "Lunar", rootNodeIds: ["night"], currentNodeId: "night", edges: [],
      nodes: {
        night: {
          id: "night", author: { role: "model" }, content: [{ type: "text", text }],
          generation: { model: "test", finishReason: "stop" },
          meta: { tags: ["Keep"] }, extensions: { other: { keep: true } }
        }
      }
    }]
  };
  const story = (await api.importOpenLoom(JSON.stringify(input))).payload;
  const signal = new AbortController().signal;
  const run = (scope: "line" | "saved") =>
    api.storyConcepts!(story.id, scope, undefined, signal, story.aggregateVersion);
  await assert.rejects(run("line"));
  assert.deepEqual((await run("saved")).passages, []);
  failSecond = false;
  const result = await run("line");
  assert.equal(result.passages.length, 42);
  assert.equal(result.passages[1]!.excerpt, "🌙 above");
  const { jsonText } = await api.exportOpenLoom(story.id);
  const exported = JSON.parse(jsonText);
  assert.equal(exported.version, "2.1");
  const night = exported.trees[0].nodes.night;
  assert.deepEqual(night.meta.tags, ["Keep"]);
  assert.deepEqual(night.extensions.other, { keep: true });
  const range = night.extensions["ai.1667"].concepts.passages[1];
  assert.equal(text.slice(range.start, range.end), "🌙 above");
  const copy = (await api.importOpenLoom(jsonText)).payload;
  assert.equal(copy.tags[0]?.name, "Keep");
  assert.equal((await api.storyConcepts!(copy.id, "saved", undefined, signal, copy.aggregateVersion)).passages.length, 42);
  duringBatch = () => configure(api, endpoint.baseUrl, false);
  await assert.rejects(run("line"), /settings/i);
  assert.equal(endpoint.requests.length, 5);
  assert.deepEqual((await run("saved")).passages, result.passages);
  await configure(api, endpoint.baseUrl);
  duringBatch = () => api.editNode(story.id, story.path[0]!, { text: "Dawn." });
  await assert.rejects(run("line"), /changed/i);
  await assert.rejects(run("line"), /changed/i);
  assert.equal(endpoint.requests.length, 6);
});

providerTest("a shared continuation keeps separate results when one route changes", async t => {
  let score = 1e20;
  const endpoint = await fakeModel(t, (_, response) => {
    response.writeHead(200).end(JSON.stringify({
      model: "uce-gemma", revision: "new", data: [{ index: 0, concepts: score ? [{ id: 2, label: "Rain", score }] : [] }]
    }));
  });
  const base = await currentDataFormatTestApp(t, modelSettings(endpoint.baseUrl), "1667-routes-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await configure(api, endpoint.baseUrl);
  const text = "Wet road.";
  const concepts = {
    model: "uce-gemma", revision: "previous", textHash: sha256(text),
    passages: [{ start: 0, end: text.length, concepts: [{ id: 1, label: "Road", score: 0.9 }] }]
  };
  const node = (id: string, prose = id) => ({ id, author: { role: "human" }, content: [{ type: "text", text: prose }] });
  const source = JSON.stringify({
    format: "open-loom", version: "2.1", trees: [{
      id: "tree", title: "Rain", rootNodeIds: ["start"], currentNodeId: "end", currentPath: ["start", "east", "end"],
      nodes: {
        start: node("start"), east: node("east"),
        west: { ...node("west", text), meta: { excluded: true }, extensions: { "ai.1667": { concepts } } },
        end: { ...node("end", text), extensions: { "ai.1667": { concepts } } }
      },
      edges: [["start", "east"], ["start", "west"], ["east", "end"], ["west", "end"]].map(([from, to]) =>
        ({ type: "continuation", sources: [{ nodeId: from }], targetNodeId: to }))
    }]
  });
  const story = (await api.importOpenLoom(source)).payload;
  const signal = new AbortController().signal;
  const analyze = () => api.storyConcepts!(story.id, "part", story.path.at(-1)!.id, signal, story.aggregateVersion);
  await assert.rejects(analyze());
  assert.equal((await api.exportOpenLoom(story.id)).jsonText, source);
  score = 0.94;
  await analyze();
  const split = await api.exportOpenLoom(story.id);
  assert.deepEqual(JSON.parse(split.jsonText).trees[0].nodes.west.extensions["ai.1667"].concepts, concepts);
  const copy = (await api.importOpenLoom(split.jsonText)).payload;
  const report = await api.storyConcepts!(copy.id, "saved", undefined, signal, copy.aggregateVersion);
  assert.deepEqual(report.passages.map(p => [p.partId === copy.path.at(-1)!.id, p.labels]), [
    [true, ["Rain"]], [false, ["Road"]]
  ]);
  const untagged = JSON.parse(source);
  delete untagged.trees[0].nodes.end.extensions;
  score = 0;
  await analyze();
  const cleared = (await api.importOpenLoom((await api.exportOpenLoom(story.id)).jsonText)).payload;
  const remaining = await api.storyConcepts!(cleared.id, "saved", undefined, signal, cleared.aggregateVersion);
  assert.deepEqual(remaining.passages.map(p => p.labels), [["Road"]]);
  const shared = (await api.importOpenLoom(JSON.stringify(untagged))).payload;
  await api.storyConcepts!(shared.id, "part", shared.path.at(-1)!.id, signal, shared.aggregateVersion);
  const exported = JSON.parse((await api.exportOpenLoom(shared.id)).jsonText);
  assert.deepEqual(exported, untagged);
  const future = JSON.stringify({ ...untagged, version: "2.2" });
  const newer = (await api.importOpenLoom(future)).payload;
  score = 0.94;
  await api.storyConcepts!(newer.id, "part", newer.path.at(-1)!.id, signal, newer.aggregateVersion);
  const preserved = await api.exportOpenLoom(newer.id);
  assert.equal(preserved.jsonText, future);
  assert.ok(preserved.fidelity.some(message => /concept tags/i.test(message)));
});

providerTest("excess concept data stops later batches and does not block a prose import", async t => {
  const concepts = Array.from({ length: 128 }, (_, id) => ({ id, score: 0.9, label: "x".repeat(240) + id }));
  const endpoint = await fakeModel(t, (body, response) => {
    response.writeHead(200).end(JSON.stringify({
      model: "uce-gemma", revision: "fixture", data: (body.input as string[]).map((_, index) => ({ index, concepts }))
    }));
  });
  const base = await currentDataFormatTestApp(t, modelSettings(endpoint.baseUrl), "1667-limit-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await configure(api, endpoint.baseUrl);
  const text = "X\n\n".repeat(320);
  const tags = {
    model: "uce-gemma", revision: "fixture", textHash: sha256(text),
    passages: Array.from({ length: 250 }, (_, i) => ({ start: i * 3, end: i * 3 + 1, concepts }))
  };
  const { payload, fidelity } = await api.importOpenLoom(JSON.stringify({
    format: "open-loom", version: "2.0", trees: [{
      id: "tree", title: "Limit", rootNodeIds: ["x"], currentNodeId: "x",
      edges: [{ type: "continuation", sources: [{ nodeId: "x" }], targetNodeId: "y" }],
      nodes: { x: { id: "x", author: { role: "human" }, content: [{ type: "text", text }],
        extensions: { "ai.1667": { concepts: tags } } },
        y: { id: "y", author: { role: "human" }, content: [{ type: "text", text: "Bird." }] } }
    }]
  }));
  assert.equal(payload.path[0]?.text, text);
  assert.ok(fidelity.some(message => /concept tags/i.test(message)));
  const signal = new AbortController().signal;
  await assert.rejects(api.storyConcepts!(payload.id, "line", undefined, signal, payload.aggregateVersion), /too many/i);
  assert.ok(endpoint.requests.length > 0 && endpoint.requests.length < 10);
  assert.deepEqual((await api.storyConcepts!(payload.id, "saved", undefined, signal, payload.aggregateVersion)).passages, []);
  const other = payload.nodes.find(node => node.parentId !== null)!;
  await api.storyConcepts!(payload.id, "part", other.id, signal, payload.aggregateVersion);
  const exported = await api.exportOpenLoom(payload.id);
  assert.ok(exported.fidelity.some(message => /concept tags/i.test(message)));
  const copy = (await api.importOpenLoom(exported.jsonText)).payload;
  const report = await api.storyConcepts!(copy.id, "saved", undefined, signal, copy.aggregateVersion);
  assert.deepEqual(report.passages.map(p => p.excerpt), ["Bird."]);
});
