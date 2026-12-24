import assert from "node:assert/strict";
import { deferred } from "./web-story-fixtures.js";
import { dependencyRewrite } from "../client/fact-dependencies.js";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { factChange, dependencyRequest } from "../shared/fact-dependencies.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream } from "./provider-http-fixture.js";

providerTest("changing a Fact checks matching descendants across lines and respects later states", async (t) => {
  const model = await fakeModel(t, (_body, response) => {
    stream(response, [JSON.stringify([
      { part: 2, quote: "A fabricated quote." }, { part: 1, quote: "MIRA unlocked it." },
      { part: 3 }, { part: 1 }, { part: 12 }
    ])]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-dependencies-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("The key");
  const append = async (parentId: string | null, text: string) =>
    (await api.createNode(id, { parentId, text })).nodes.find(node => node.preview === text.normalize("NFC"))!.id;
  const root = await append(null, "Mira arrived.");
  const anchor = await append(root, "Mira took the key.");
  const first = await append(anchor, "At dusk MIRA unlocked it.");
  const next = await append(first, "The sentinel turned the lock.");
  await append(first, "Miranda watched.");
  await api.createNode(id, { parentId: first, text: "x".repeat(600_000) });
  await append(first, "The sentinel had a dream.");
  await append(first, "A dream.");
  const later = await append(first, "Mira changed her mind.");
  await append(later, "Mira left.");
  await append(root, "Mira waited.");
  const gate = "Rene\u0301 opened the gate.";
  const other = await append(anchor, gate);
  await append(other, "Mira was asleep.");
  const fact = (await api.createFact(id, {
    name: "Mira", anchorPartId: anchor, text: "She has a key.", activation: "keyed",
    keys: ["sentinel", "/René/i"], secondaryKeys: ["dream"], secondaryMode: "not"
  })).facts[0]!;
  const before = await api.createFactState!(id, fact.id, { anchorPartId: later, ends: true });
  const saved = await api.patchFactState!(id, fact.id, fact.states[0]!.id, { text: "She lost the key." });
  await api.listStories();
  await assert.rejects(api.patchFactState!(id, fact.id, fact.states[0]!.id,
    { text: "The key was sold." }, before.aggregateVersion), /changed|conflict|revision/iu);
  const change = factChange(before, saved, fact.id)!;
  const input = dependencyRequest(change, saved);
  const plan = await api.factDependencies!(input);
  assert.equal(plan.partCount, 5);
  assert.equal(plan.unchecked, 1);
  assert.equal(plan.requestCount, 1);
  assert.equal(model.requests.length, 0);
  const result = await api.factDependencies!({ ...input, planToken: plan.planToken });
  assert.equal(model.requests.length, 1);
  const prompt = JSON.stringify(model.requests[0]!.messages);
  assert.match(prompt, /She has a key\./u);
  assert.match(prompt, /She lost the key\./u);
  assert.match(prompt, /Mira was asleep/u);
  assert.doesNotMatch(prompt, /arrived|took the key|Miranda|dream|changed her mind|left|waited/u);
  assert.deepEqual(result.findings.map(row => [row.partId, row.quote]), [
    [first, "MIRA unlocked it."], [next, "The sentinel turned the lock."], [other, gate]
  ]);
  assert.deepEqual(await api.loadStory(id), saved);
  await api.editNode(id, saved.path.at(-1)!, { text: "Mira woke up." });
  await assert.rejects(api.factDependencies!({ ...input, planToken: plan.planToken }), /changed/u);
  assert.equal(model.requests.length, 1);
});

providerTest("a new anchored state replaces the inherited value only below its anchor", async (t) => {
  const model = await fakeModel(t, (_body, response) => stream(response, ["not JSON"]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-new-state-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("The bridge");
  const root = (await api.createNode(id, { parentId: null, text: "Bridge." })).path[0]!.id;
  const before = await api.createFact(id, { name: "Bridge", text: "It stands." });
  const fact = before.facts[0]!;
  const saved = await api.createFactState!(id, fact.id, { anchorPartId: root, text: "It fell." });
  const change = factChange(before, saved, fact.id)!;
  assert.equal((await api.factDependencies!(dependencyRequest(change, saved))).partCount, 0);
  const latest = await api.createNode(id, { parentId: root, text: "The bridge creaked." });
  const input = dependencyRequest(change, latest);
  const plan = await api.factDependencies!(input);
  assert.equal(plan.partCount, 1);
  await assert.rejects(api.factDependencies!({ ...input, planToken: "0".repeat(64) }), /plan/u);
  assert.equal(model.requests.length, 0);
  await assert.rejects(api.factDependencies!({ ...input, planToken: plan.planToken }), /invalid/u);
  assert.match(JSON.stringify(model.requests[0]!.messages), /It stands\./u);
  assert.deepEqual(await api.loadStory(id), latest);
});

providerTest("a dependency check waits for a story generation in another client", async (t) => {
  const started = deferred<void>();
  const finish = deferred<void>();
  const model = await fakeModel(t, async (_, response) => {
    started.resolve();
    await finish.promise;
    stream(response, ["The bridge swayed."]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-dependency-busy-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Bridge");
  const root = (await api.createNode(id, { parentId: null, text: "The bridge stands." })).path[0]!.id;
  const before = await api.createFact(id, { name: "Bridge", text: "Open" });
  const saved = await api.patchFact(id, before.facts[0]!.id, { text: "Closed" });
  const change = factChange(before, saved, before.facts[0]!.id)!;
  const writing = api.continueStory(id, "Write on.", "bridge", { parentId: root }, () => {}, new AbortController().signal);
  const reader = createApi(base, undefined, connection);
  try {
    await started.promise;
    const input = dependencyRequest(change, await reader.loadStory(id));
    await assert.rejects(reader.factDependencies!(input), { code: "resource_busy" });
  } finally {
    finish.resolve();
    await writing;
  }
  const plan = await reader.factDependencies!(dependencyRequest(change, await reader.loadStory(id)));
  assert.equal(plan.partCount, 2);
  assert.equal(model.requests.length, 1);
});

providerTest("a failed batch stays unchecked and part numbers stay local to each request", async (t) => {
  const model = await fakeModel(t, (_body, response) => {
    stream(response, [model.requests.length === 2 ? "not JSON" : '[{"part":1}]']);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-dependency-batch-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Bridge");
  for (let i = 1; i <= 25; i++) await api.createNode(id, { parentId: null, text: "Bridge " + i });
  const before = await api.createFact(id, { name: "Bridge", text: "The bridge is open." });
  const saved = await api.patchFact(id, before.facts[0]!.id, { text: "The bridge is closed." });
  const input = dependencyRequest(factChange(before, saved, before.facts[0]!.id)!, saved);
  const plan = await api.factDependencies!(input);
  assert.equal(plan.requestCount, 3);
  const result = await api.factDependencies!({ ...input, planToken: plan.planToken });
  assert.equal(result.partCount, 25);
  assert.equal(result.unchecked, 12);
  assert.deepEqual(result.findings.map(row => row.quote), ["Bridge 1", "Bridge 25"]);
  assert.deepEqual(await api.loadStory(id), saved);
});

providerTest("moving a state checks both lines against their own previous value", async (t) => {
  const model = await fakeModel(t, (_body, response) => stream(response, ['```json\n[{"part":1}]\n```']));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-moved-state-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Bridge");
  const east = (await api.createNode(id, { parentId: null, text: "East bridge." })).path[0]!.id;
  await api.createNode(id, { parentId: east, text: "The bridge is blocked." });
  const west = (await api.createNode(id, { parentId: null, text: "West bridge." })).path[0]!.id;
  await api.createNode(id, { parentId: west, text: "They cross the bridge." });
  const fact = (await api.createFact(id, { name: "Bridge", text: "Open" })).facts[0]!;
  const before = await api.createFactState!(id, fact.id, { anchorPartId: east, text: "Closed" });
  const state = before.facts[0]!.states.find(item => item.anchorPartId === east)!;
  const moved = await api.patchFactState!(id, fact.id, state.id, { anchorPartId: west });
  const input = dependencyRequest(factChange(before, moved, fact.id)!, moved);
  const plan = await api.factDependencies!(input);
  assert.equal(plan.requestCount, 2);
  const result = await api.factDependencies!({ ...input, planToken: plan.planToken });
  assert.deepEqual(result.findings.map(row => row.quote), ["The bridge is blocked.", "They cross the bridge."]);
  const prompts = model.requests.map(body => JSON.stringify(body.messages));
  assert.match(prompts[0]!, /Closed.*Open.*blocked/u);
  assert.match(prompts[1]!, /Open.*Closed.*cross/u);
  const deleted = await api.deleteFactState!(id, fact.id, state.id);
  const after = await api.factDependencies!(dependencyRequest(factChange(moved, deleted, fact.id)!, deleted));
  assert.equal(after.partCount, 1);
  const ended = await api.createFactState!(id, fact.id, { anchorPartId: west, ends: true });
  const ending = factChange(deleted, ended, fact.id)!;
  const endInput = dependencyRequest(ending, ended);
  const endPlan = await api.factDependencies!(endInput);
  const checked = await api.factDependencies!({ ...endInput, planToken: endPlan.planToken });
  const rewrite = await dependencyRewrite(ending, checked.findings[0]!, ended);
  assert.match(rewrite!.instruction, /Obsolete Fact.*Open/u);
  assert.match(rewrite!.instruction, /no longer applies/u);
});
