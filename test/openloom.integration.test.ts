import assert from "node:assert/strict";
import { access, copyFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { parseOpenLoom, type OpenLoomDocument } from "@1667-ai/openloom";
import { opaquePng } from "./image-fixtures.js";
import { sha256 } from "../server/story-format.js";
import { StoryService } from "../server/story-service.js";
import type { StoryPayload } from "../shared/types.js";
import { fetchWithApiProtocol } from "./http-test-client.js";
import { testApp } from "./story-server-fixture.js";

async function open(t: TestContext, dataDir: string) {
  const service = StoryService.withoutDiagnostics({ dataDir });
  await service.init();
  t.after(() => service.dispose());
  return service;
}

function example(): OpenLoomDocument {
  const node = (id: string, text: string) => ({
    id, content: [{ type: "text", text }], author: { role: "human" }
  });
  const edge = (from: string, to: string) => ({
    type: "continuation", sources: [{ nodeId: from }], targetNodeId: to
  });
  return {
    format: "open-loom", version: "2.1",
    extensions: { other: { unknown: [1, false] } },
    trees: [{
      id: "routes", title: "Departure", mode: "buffer", rootNodeIds: ["home"],
      currentNodeId: "end", currentPath: ["home", "west", "end"],
      nodes: {
        end: {
          ...node("end", " 🌙 over the water."), author: { role: "model" },
          generation: {
            model: "sample", request: { prompt: "original private prompt" },
            tokens: { startByte: 5, items: [{ text: " over", logprob: -0.5 }] },
            finishReason: "stop", other: { custom: true }
          }
        },
        west: node("west", "west"), east: node("east", "east"),
        home: node("home", "Go ")
      },
      edges: [
        edge("home", "east"), edge("home", "west"), edge("east", "end"), edge("west", "end"),
        { ...edge("west", "east"), type: "annotation" }
      ]
    }]
  };
}

test("a new story keeps hidden takes, chapters, tags, directions and branch Facts across a restart", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-openloom-"));
  const service = await open(t, root);
  const { id } = await service.createStory("Roads");
  const start = await service.createNode(id, { parentId: null, text: "A", instruction: "Open" });
  const parentId = start.path[0]!.id;
  await service.createNode(id, { parentId, text: " first", instruction: "Original" });
  const chosen = await service.createNode(id, { parentId, text: " second", instruction: "Take two" });
  const last = chosen.path.at(-1)!.id;
  await service.putBookmark(id, last, "Keep", "Canon");
  await service.createChapterBreak(id, parentId, "Crossing");
  await service.createFact(id, { name: "Ferry", text: "Runs daily", anchorPartId: last });
  const exported = await service.exportOpenLoom(id);
  const tree = parseOpenLoom(exported.jsonText).trees[0]!;
  assert.equal(tree.mode, "buffer");
  assert.equal(Object.keys(tree.nodes).length, 3);
  assert.equal(tree.currentNodeId, last);
  assert.equal(tree.nodes[last]!.meta?.bookmarked, true);
  assert.equal(tree.nodes[chosen.nodes[1]!.id]!.content[0]!.text, "\n\nfirst");
  const copy = await service.importOpenLoom(exported.jsonText);
  assert.notEqual(copy.payload.id, id);
  await service.dispose();
  const next = await open(t, root);
  const saved = await next.loadStory(copy.payload.id);
  assert.equal(saved.nodes.length, 3);
  assert.deepEqual(saved.path.map(part => part.text), ["A", "second"]);
  assert.equal(saved.path.at(-1)!.instruction, "Take two");
  assert.equal(saved.chapterBreaks[0]!.parentPartId, saved.path[0]!.id);
  assert.equal(saved.tags[0]!.status, "Canon");
  assert.equal(saved.facts[0]!.name, "Ferry");
  assert.equal(saved.facts[0]!.states[0]!.anchorPartId, saved.path.at(-1)!.id);
});

test("shared continuations open on the selected route and keep generation evidence after restart", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-openloom-"));
  const source = example();
  const first = await open(t, root);
  const { payload } = await first.importOpenLoom(JSON.stringify(source));
  assert.equal(payload.path.map(part => part.text).join(""), "Go west 🌙 over the water.");
  assert.equal(payload.nodes.length, 5);
  assert.equal(JSON.stringify(payload).includes("original private prompt"), false);
  await first.dispose();
  const next = await open(t, root);
  const tokens = await next.getTokenProbabilities(payload.id, payload.path.at(-1)!.id);
  assert.equal(tokens.textOffset, 3);
  assert.equal(tokens.steps[0]!.logprob, -0.5);
  const saved = await next.exportOpenLoom(payload.id);
  const document = parseOpenLoom(saved.jsonText);
  assert.deepEqual(document.extensions, source.extensions);
  assert.deepEqual(document.trees[0]!.edges, source.trees[0]!.edges);
  assert.deepEqual(document.trees[0]!.currentPath, ["home", "west", "end"]);
  assert.deepEqual(document.trees[0]!.nodes.end!.generation, source.trees[0]!.nodes.end!.generation);
  assert.match(saved.fidelity.join(" "), /private/i);
});

test("HTTP exports Open Loom by default and rejects a bad reference before creating a story", async t => {
  const base = await testApp(t, "1667-openloom-http-");
  const submit = (body: string) => fetchWithApiProtocol(base + "/api/import/openloom", {
    method: "POST", headers: { "content-type": "application/json" }, body
  });
  const raw = JSON.stringify(example());
  assert.equal((await submit(raw.replace('"targetNodeId":"east"', '"targetNodeId":"missing"'))).status, 400);
  assert.equal((await submit('{"format":"extra",' + raw.slice(1))).status, 400);
  const created = await submit(raw);
  assert.equal(created.status, 201);
  const { payload } = await created.json() as { payload: StoryPayload };
  const url = base + "/api/stories/" + payload.id + "/export";
  const legacy = await fetchWithApiProtocol(url);
  assert.match(legacy.headers.get("content-type")!, /markdown/);
  assert.equal((await legacy.text()).includes("original private prompt"), false);
  const response = await fetchWithApiProtocol(url + "/openloom");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition")!, /\.openloom"/);
  assert.match(response.headers.get("content-type")!, /json/);
  assert.equal(parseOpenLoom(await response.text()).trees[0]!.title, "Departure");
});

test("editing one route keeps the sibling, annotations and media without reusing stale tokens", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-openloom-"));
  const file = example();
  const home = file.trees[0]!.nodes.home!;
  file.trees[0]!.edges[3]!.id = "west-end";
  file.trees[0]!.edges[3]!.extensions = { label: "original" };
  file.trees[0]!.edges.push({ ...file.trees[0]!.edges[3]!, id: "parallel" });
  const png = Buffer.from(await opaquePng(8, 8));
  home.content.push(
    { type: "image", mimeType: "image/png", ref: "data:image/png;base64," + png.toString("base64") },
    { type: "audio", mimeType: "audio/mpeg", ref: "https://example.invalid/audio.mp3" }
  );
  const first = await open(t, root);
  const { payload } = await first.importOpenLoom(JSON.stringify(file));
  await first.dispose();
  const next = await open(t, root);
  const latest = await next.loadStory(payload.id);
  assert.equal(latest.path[0]!.imageAttachments?.[0]?.width, 8);
  const end = latest.path.at(-1)!;
  await next.editNode(latest.id, end.id, { text: "At dawn.", expectedTextHash: sha256(end.text) });
  const exported = await next.exportOpenLoom(latest.id);
  const tree = parseOpenLoom(exported.jsonText).trees[0]!;
  assert.equal(tree.nodes[tree.currentNodeId!]!.content[0]!.text, "At dawn.");
  assert.equal(tree.nodes[tree.currentNodeId!]!.generation, undefined);
  assert.ok(!JSON.stringify(tree.nodes[tree.currentNodeId!]!).includes(" over"));
  assert.equal(tree.nodes.end!.generation?.request?.prompt, "original private prompt");
  assert.deepEqual(tree.nodes.home!.content, home.content);
  assert.ok(tree.edges.some(edge => edge.type === "annotation"));
  const chosen = tree.edges.find(edge => edge.id === "west-end")!;
  assert.equal(chosen.targetNodeId, tree.currentNodeId);
  assert.equal(chosen.extensions!.label, "original");
  assert.equal(tree.edges.find(edge => edge.id === "parallel")!.targetNodeId, chosen.targetNodeId);
  const copy = await next.importOpenLoom(exported.jsonText);
  assert.equal(copy.payload.nodes.length, 5);
  assert.deepEqual(copy.payload.path.map(part => part.text), ["Go ", "west", "At dawn."]);
});

test("empty stories and alternative beginnings round-trip without an extra take", async t => {
  const service = await open(t, await mkdtemp(path.join(tmpdir(), "1667-openloom-")));
  const { id } = await service.createStory("Empty");
  const empty = await service.importOpenLoom((await service.exportOpenLoom(id)).jsonText);
  assert.deepEqual(empty.payload.nodes, []);
  for (const text of ["First", "Second"]) await service.createNode(id, { parentId: null, text, instruction: "" });
  const forest = await service.importOpenLoom((await service.exportOpenLoom(id)).jsonText);
  assert.equal(forest.payload.nodes.filter(node => node.parentId === null).length, 2);
  assert.equal(forest.payload.path[0]!.text, "Second");
});

test("an edit preserves block boundaries, external tags and an explicit bookmark removal", async t => {
  const service = await open(t, await mkdtemp(path.join(tmpdir(), "1667-openloom-")));
  const source = example();
  const take = source.trees[0]!.nodes.west!;
  take.content = [
    { type: "text", text: "west", language: "en" },
    { type: "image", ref: "https://example.invalid/map", mimeType: "image/png" },
    { type: "text", text: " gate", style: "italic" }
  ];
  take.meta = { tags: ["gate"] };
  const { payload } = await service.importOpenLoom(JSON.stringify(source));
  const part = payload.path[1]!;
  assert.equal(payload.tags[0]!.name, "gate");
  await service.deleteBookmark(payload.id, part.id);
  await service.editNode(payload.id, part.id, { text: "west bank", expectedTextHash: sha256(part.text) });
  const result = await service.exportOpenLoom(payload.id);
  const saved = parseOpenLoom(result.jsonText).trees[0]!.nodes.west!;
  assert.deepEqual(saved.content, [take.content[0], take.content[1], { ...take.content[2], text: " bank" }]);
  assert.deepEqual(saved.meta!.tags, ["gate"]);
  assert.deepEqual((await service.importOpenLoom(result.jsonText)).payload.tags, []);
});

test("Open Loom context entries create anchored Facts that stop on the named branch", async t => {
  const service = await open(t, await mkdtemp(path.join(tmpdir(), "1667-openloom-")));
  const source = example();
  source.trees[0]!.extensions = { "ai.1667": {
    contextEntries: [{ text: "Jo has the key.", startNodeId: "home", stopNodeIds: ["east"] }, { future: true }]
  } };
  const { payload } = await service.importOpenLoom(JSON.stringify(source));
  const fact = payload.facts[0]!;
  assert.equal(fact.states[0]!.anchorPartId, payload.path[0]!.id);
  assert.equal(fact.states[1]!.anchorPartId, payload.nodes.find(n =>
    n.parentId === payload.path[0]!.id && n.id !== payload.path[1]!.id)!.id);
  assert.ok("ends" in fact.states[1]!);
  await service.renameStory(payload.id, "New title");
  const saved = parseOpenLoom((await service.exportOpenLoom(payload.id)).jsonText);
  const extra = saved.trees[0]!.extensions!["ai.1667"] as { contextEntries: unknown[] };
  assert.deepEqual(extra.contextEntries, [{ future: true }]);
});

test("excluded prose stays out of story and model inputs but survives an Open Loom export", async t => {
  const service = await open(t, await mkdtemp(path.join(tmpdir(), "1667-openloom-")));
  const source = example();
  const part = source.trees[0]!.nodes.west!;
  part.meta = { excluded: true };
  delete source.trees[0]!.mode;
  part.content = [
    { type: "text", text: "private diary" },
    { type: "image", mimeType: "image/png", ref: "data:image/png;base64," + Buffer.from(await opaquePng(8, 8)).toString("base64") }
  ];
  const { payload } = await service.importOpenLoom(JSON.stringify(source));
  assert.equal(JSON.stringify(await service.loadStory(payload.id)).includes("private diary"), false);
  await service.renameStory(payload.id, "New title");
  const copy = parseOpenLoom((await service.exportOpenLoom(payload.id)).jsonText);
  assert.equal(copy.trees[0]!.nodes.west!.content[0]!.text, "private diary");
  assert.equal(copy.trees[0]!.nodes.west!.meta!.excluded, true);
  assert.equal(copy.trees[0]!.mode ?? "dialogue", "dialogue");
  await service.editNode(payload.id, payload.path[1]!.id, { text: "Public.", expectedTextHash: sha256("") });
  const edited = await service.exportOpenLoom(payload.id);
  const reopened = await service.importOpenLoom(edited.jsonText);
  assert.equal(reopened.payload.path[1]!.text, "Public.");
  assert.equal(reopened.payload.path[1]!.imageAttachments, undefined);
});

test("a retained source belongs to one story and is collected after deletion", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-openloom-"));
  const service = await open(t, root);
  const source = example();
  const first = await service.importOpenLoom(JSON.stringify(source));
  source.trees[0]!.title = "Separate";
  const second = await service.importOpenLoom(JSON.stringify(source));
  const file = (id: string) => path.join(root, "stories", id, "openloom.json");
  await copyFile(file(first.payload.id), file(second.payload.id));
  await assert.rejects(service.exportOpenLoom(second.payload.id), /source.*story/i);
  await service.deleteStory(first.payload.id);
  await service.dispose();
  await assert.rejects(access(file(first.payload.id)), { code: "ENOENT" });
  await access(file(second.payload.id));
});
