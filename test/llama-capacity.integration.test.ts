import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { createApi } from "../client/http-api.js";
import { ApiFailureError, ApiHttpError } from "../client/api-error.js";
import { attachHttpServer } from "../client/http-attach.js";
import { createDurableMutationId } from "../shared/durable-mutation-id.js";
import { settingsProviderProbeTarget } from "../shared/settings-provider-probe.js";
import { settingsTextDraftForView } from "../shared/settings-text-draft.js";
import { buildSettingsSaveDocument, contextWindowWarning } from "../shared/settings-save-document.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream } from "./provider-http-fixture.js";
import { unsavedWork } from "../web/src/app/unsaved-work.js";
import { connectedState, createActionsForStore, fakeApi, linearPayload, lostAnswer, storeOpenOn, toasts, waitFor } from "./web-story-fixtures.js";

async function connect(t: TestContext, reply: Parameters<typeof fakeModel>[1], manual?: number) {
  const capacity = { size: 8192, slots: 1, props: true, delay: 0, model: "test-model", aliases: [] as string[],
    contextLength: undefined as number | undefined };
  const model = await fakeModel(t, reply, undefined, async (path) => {
    if (path === "/v1/models") return { data: [{
      id: capacity.model, aliases: capacity.aliases, owned_by: "llamacpp", context_length: capacity.contextLength,
      max_context_length: 131072,
      meta: { n_ctx: capacity.size, n_ctx_train: 262144 }
    }] };
    if (path === "/props" && capacity.props) {
      if (capacity.delay) await new Promise((resolve) => setTimeout(resolve, capacity.delay));
      return { default_generation_settings: { n_ctx: capacity.size }, total_slots: capacity.slots };
    }
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl + "/v1"), "1667-llama-context-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const view = await api.getSettings();
  assert.ok(view.editable);
  const { document } = view;
  const { modelId } = document.profiles[document.routing.default]!;
  const selected = document.models[modelId]!;
  const connectionId = selected.connectionId;
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    transportOperationId: `fixture:${mutationId}`, mutationId, expectedStateGeneration: view.stateGeneration,
    document: {
      ...document,
      connections: { ...document.connections,
        [connectionId]: { ...document.connections[connectionId]!, preset: "llama-cpp" } },
      models: { ...document.models, [modelId]: {
        ...selected, discovered: { contextWindow: 32768 }, overrides: manual ? { contextWindow: manual } : {}
      } }
    }
  });
  return { api, capacity, requests: model.requests };
}

providerTest("llama.cpp discovery and reconnect follow the loaded slot even if props is unavailable", async (t) => {
  const { api, capacity } = await connect(t, () => assert.fail("unexpected generation"));
  capacity.props = false;
  const view = await api.getSettings();
  const target = settingsProviderProbeTarget(view, view.effective, {});
  assert.equal((await api.discoverModels(target)).models[0]?.contextWindow, 8192);
  assert.equal((await api.probeContextWindow(target)).contextWindow, 8192);
  assert.equal(view.effectiveProse.contextWindow, 8192);
  capacity.size = 65536;
  const next = await api.getSettings();
  assert.equal(next.stateGeneration, view.stateGeneration);
  assert.equal(next.effectiveProse.contextWindow, 65536);
  capacity.size = -1;
  assert.equal((await api.discoverModels(target)).models[0]?.contextWindow, null);
  assert.equal((await api.getSettings()).effectiveProse.contextWindow, 65536);
  capacity.contextLength = 131072;
  assert.equal((await api.getSettings()).effectiveProse.contextWindow, 65536);
  capacity.contextLength = 4096;
  assert.equal((await api.probeContextWindow(target)).contextWindow, 4096);
  capacity.model = "other";
  capacity.props = true;
  capacity.size = 2048;
  assert.equal((await api.probeContextWindow(target)).contextWindow, null);
  capacity.aliases = ["test-model"];
  assert.equal((await api.probeContextWindow(target)).contextWindow, 2048);
});

providerTest("a catalog-only router refreshes the estimate on reconnect", async (t) => {
  const { api, capacity } = await connect(t, () => assert.fail("unexpected generation"));
  capacity.size = 0;
  capacity.props = false;
  capacity.contextLength = 32768;
  assert.equal((await api.getSettings()).effectiveProse.contextWindow, 32768);
  capacity.contextLength = 8192;
  assert.equal((await api.getSettings()).effectiveProse.contextWindow, 8192);
});

providerTest("slow properties preserve the catalog context without assuming parallel slots", async (t) => {
  const { api, capacity } = await connect(t, () => assert.fail("unexpected generation"));
  capacity.delay = 1900;
  capacity.slots = 4;
  const view = await api.getSettings();
  assert.ok(view.editable);
  assert.equal(view.effectiveProse.contextWindow, 8192);
  assert.equal(view.effectiveProseSlots, undefined);
});

providerTest("llama.cpp limits the meter and admission, preserves manual settings and warns only above capacity", async (t) => {
  const { api, capacity, requests } = await connect(t, (_, response) => stream(response, ["The door opened."]), 16384);
  const view = await api.getSettings();
  const draft = settingsTextDraftForView(view);
  assert.equal(draft.generation.contextWindow, 16384);
  assert.match(contextWindowWarning(draft) ?? "", /8,192/);
  assert.equal(view.effectiveProse.contextWindow, 8192);
  assert.ok(view.editable);
  const discovery = await api.discoverModels(settingsProviderProbeTarget(view, view.effective, {}));
  const document = buildSettingsSaveDocument(draft, {
    ...discovery, models: discovery.models.map((entry) => ({ ...entry, contextWindow: null }))
  });
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    transportOperationId: `fixture:${mutationId}`, mutationId, expectedStateGeneration: view.stateGeneration, document
  });
  capacity.model = "other";
  assert.equal((await api.getSettings()).effectiveProse.contextWindow, 8192);
  const { id } = await api.createStory("North Light");
  await assert.rejects(api.continueStory(id, "go ".repeat(12000), crypto.randomUUID(), { parentId: null },
    () => {}, new AbortController().signal), /context window/);
  assert.equal(requests.length, 0);
  capacity.model = "test-model";
  capacity.size = 32768;
  const larger = await api.getSettings();
  assert.equal(larger.effectiveProse.contextWindow, 16384);
  assert.equal(contextWindowWarning(settingsTextDraftForView(larger)), null);
});

providerTest("replacing the detected size warns immediately even if the field was cleared first", async (t) => {
  const { api } = await connect(t, () => assert.fail("unexpected generation"));
  const store = storeOpenOn(await api.createStory("North Light"), null);
  store.set((state) => ({ ...state, connection: connectedState(api), route: { kind: "settings" } }));
  const { actions } = createActionsForStore(store);
  await actions.settings.load();
  t.after(() => actions.settings.leave());
  actions.settings.open();
  await waitFor(() => store.get().settings.kind === "loaded");
  actions.settings.setContextSize("");
  const cleared = store.get().settings;
  assert.ok(cleared.kind === "loaded");
  assert.equal(cleared.draft.generation.contextWindow, null);
  actions.settings.setContextSize("16384");
  const edited = store.get().settings;
  assert.ok(edited.kind === "loaded");
  assert.match(contextWindowWarning(edited.draft) ?? "", /8,192/);
  actions.settings.setModel("different-model");
  const changed = store.get().settings;
  assert.ok(changed.kind === "loaded");
  assert.equal(contextWindowWarning(changed.draft), null);
});

providerTest("a model selection probe updates the warning while preserving a new manual limit", async (t) => {
  const { api, capacity } = await connect(t, () => assert.fail("unexpected generation"));
  const store = storeOpenOn(await api.createStory("North Light"), null);
  store.set((state) => ({ ...state, connection: connectedState(api), route: { kind: "settings" } }));
  const { actions } = createActionsForStore(store);
  await actions.settings.load();
  t.after(() => actions.settings.leave());
  actions.settings.open();
  await waitFor(() => store.get().settings.kind === "loaded");
  capacity.model = "other";
  actions.settings.pickModel({ remoteId: "other", name: "Other", contextWindow: 32768, maxOutputTokens: null, source: "openai-models" });
  actions.settings.setContextSize("16384");
  await waitFor(() => {
    const settings = store.get().settings;
    return settings.kind === "loaded" && settings.probe?.kind === "done";
  }, 5000);
  const settings = store.get().settings;
  assert.ok(settings.kind === "loaded");
  assert.equal(settings.draft.generation.contextWindow, 16384);
  assert.match(contextWindowWarning(settings.draft) ?? "", /8,192/);
});

providerTest("a successful Continue also updates the web window and slot count", async (t) => {
  const { api, capacity } = await connect(t, (_, response) => stream(response, ["The keeper waited."]));
  const store = storeOpenOn(await api.createStory("North Light"), null);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  t.after(actions.context.start());
  await actions.context.refreshRuntime();
  await waitFor(() => store.get().context.projection?.contextWindow === 8192);
  capacity.size = 4096;
  capacity.slots = 2;
  const result = await actions.generation.continue({ instruction: "Open the door." });
  assert.equal(result.kind, "written", toasts(store).join());
  await waitFor(() => store.get().context.projection?.contextWindow === 4096);
  assert.equal(store.get().context.runtime?.runtime.proseSlots, 2);
});

providerTest("llama.cpp context rejection refreshes the web meter without resending the request", async (t) => {
  const { api, capacity, requests } = await connect(t, (_, response) => {
    capacity.size = 4096;
    response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({
      error: { message: "request (5100 tokens) exceeds the available context size (4096 tokens), try increasing it" }
    }));
  });
  const story = await api.createStory("North Light");
  const store = storeOpenOn(story, null);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  t.after(actions.context.start());
  await actions.generation.continue({ instruction: "Open the door." });
  assert.match(toasts(store).join(), /exceeds the available context size/);
  await waitFor(() => store.get().context.projection?.contextWindow === 4096);
  assert.equal(requests.filter((body) => body.stream).length, 1);
});

providerTest("when the model is unavailable the last known limit applies to the warning and admission", async (t) => {
  const { api, capacity, requests } = await connect(t, (_, response) => stream(response, ["Unexpected."]), 65536);
  capacity.model = "other";
  const view = await api.getSettings();
  assert.equal(view.effectiveProse.contextWindow, 32768);
  assert.match(contextWindowWarning(settingsTextDraftForView(view)) ?? "", /32,768/);
  const { id } = await api.createStory("North Light");
  await assert.rejects(api.continueStory(id, "go ".repeat(50000), crypto.randomUUID(), { parentId: null },
    () => {}, new AbortController().signal), /context window/);
  assert.equal(requests.length, 0);
});

providerTest("web admission refreshes the meter after a smaller window prevents dispatch", async (t) => {
  const { api, capacity, requests } = await connect(t, (_, response) => stream(response, ["Unexpected."]));
  const store = storeOpenOn(await api.createStory("North Light"), null);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  t.after(actions.context.start());
  await actions.context.refreshRuntime();
  await waitFor(() => store.get().context.projection?.contextWindow === 8192);
  capacity.size = 1024;
  await actions.generation.continue({ instruction: "go ".repeat(2600) });
  assert.match(toasts(store).join(), /context window/);
  await waitFor(() => store.get().context.projection?.contextWindow === 1024);
  assert.equal(requests.filter((body) => body.stream).length, 0);
});

const directions = ["Hide the key.", "Break the lock.", "Open the window."];

providerTest("a failed settings refresh prevents grouping with an old slot count", async (t) => {
  const { api, capacity } = await connect(t, () => assert.fail("unexpected generation"));
  capacity.slots = 2;
  const view = await api.getSettings();
  const store = storeOpenOn(linearPayload([]), null);
  let online = true;
  const transport = fakeApi({
    getSettings: async () => {
      if (!online) throw new Error("Settings unavailable");
      return view;
    },
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    continueStory: async (_id, instruction, genId) => ({
      payload: linearPayload([genId], { nodeOverrides: { [genId]: { genId, instruction } } })
    })
  });
  store.set((state) => ({ ...state, connection: connectedState(transport.api) }));
  const { actions } = createActionsForStore(store);
  await actions.context.refreshRuntime();
  await actions.directions.suggest();
  for (const index of [0, 1]) actions.directions.change(index, { selected: true });
  online = false;
  await actions.directions.submit();
  assert.deepEqual(transport.continueCalls.map((call) => call.instruction), directions.slice(0, 2));
});

for (const count of [1, 2, 3]) {
  providerTest(`an uncertain HTTP operation leaves submitted directions unchecked (count ${count})`, async (t) => {
    const { api, capacity } = await connect(t, () => assert.fail("unexpected generation"));
    capacity.slots = count;
    const story = await api.createStory("North Light");
    const store = storeOpenOn(story, null);
    const transport = fakeApi({
      getSettings: () => api.getSettings(),
      methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
      continueStory: async () => {
        if (count === 3) throw new ApiHttpError({
          kind: "plain", code: "generation_outcome_unknown", message: "Unknown outcome", status: 503
        }, false);
        throw new ApiFailureError({
          kind: "plain", code: "operation_expired", message: "Operation interrupted", status: 408,
          ...(count === 1 && { timeout: "operation-lease" as const })
        });
      },
      loadStory: async () => story
    });
    store.set((state) => ({ ...state, connection: connectedState(transport.api) }));
    const { actions } = createActionsForStore(store);
    await actions.directions.suggest();
    for (let i = 0; i < count; i++) actions.directions.change(i, { selected: true });
    await actions.directions.submit();
    assert.deepEqual(store.get().directions?.choices?.map((row) => row.selected), [false, false, false]);
    assert.equal(transport.createNodeCalls.length, 0);
  });
}

for (const failure of ["a lost reply", "a deadline before text", "a deadline after text"]) {
  providerTest(`only unsubmitted advisor edits remain in unsaved work after ${failure}`, (t) =>
    verifyUnsentDirections(t, failure));
}

async function verifyUnsentDirections(t: TestContext, failure: string) {
  const { api, capacity } = await connect(t, (_, response) => stream(response, ["The keeper waited."]));
  capacity.slots = 2;
  const story = await api.createStory("North Light");
  const store = storeOpenOn(story, null);
  const transport = {
    ...api,
    suggestDirections: async () => directions.map((direction) => ({ direction, advisor: "Reader" })),
    async continueStory(...args: Parameters<typeof api.continueStory>) {
      if (failure === "a deadline before text") args[4] = () => {};
      await api.continueStory(...args);
      if (failure !== "a lost reply") {
        throw new ApiFailureError({
          kind: "plain", code: "provider_failure", message: "Timed out", status: 504, timeout: "operation-lease"
        });
      }
      throw lostAnswer();
    }
  };
  store.set((state) => ({ ...state, connection: connectedState(transport) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  for (const index of directions.keys()) {
    actions.directions.change(index, { selected: index !== 1, direction: "Now " + directions[index] });
  }
  await actions.directions.submit();
  await actions.story.load(story.id);
  assert.equal((await api.loadStory(story.id)).nodes.length, 2);
  const state = store.get();
  const unsaved = unsavedWork(state.editor, state.compose, state.facts, state.notes, state.settings,
    state.aside, {}, state.directions, state.directionDrafts);
  assert.deepEqual(unsaved.map((item) => item.text), ["Now " + directions[1]]);
}

providerTest("stopping concurrent advisor requests saves only the visible partial and its Generation Record", async (t) => {
  const partial = "The keeper broke the lock.";
  let hidden = false;
  const { api, capacity } = await connect(t, async (body, response) => {
    if (!body.stream) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/event-stream" });
    const visible = JSON.stringify(body.messages).includes(directions[1]!);
    if (visible) await waitFor(() => hidden);
    else hidden = true;
    const content = visible ? partial : "The keeper hid the key.";
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`);
  });
  capacity.slots = 2;
  const { id } = await api.createStory("North Light");
  const controller = new AbortController();
  const genId = crypto.randomUUID();
  let received = "";
  const result = await api.continueStory(id, directions[1]!, genId,
    { parentId: null, advisorDirections: [directions[0]!] }, (delta) => {
      received += delta;
      controller.abort();
    }, controller.signal);
  assert.equal(result, null);
  assert.equal(received, partial);
  await api.createNode(id, { parentId: null, text: received, instruction: directions[1]!, genId });
  const story = await api.loadStory(id);
  assert.equal(story.nodes.length, 1);
  assert.equal(story.path[0]?.text, partial);
  assert.equal((await api.getGenerationRecords(id, story.path[0]!.id)).length, 1);
});

providerTest("a first advisor request retains its measured limit across an unavailable probe", async (t) => {
  const { api, capacity } = await connect(t, (_, response) => stream(response, ["The keeper waited."]));
  capacity.slots = 2;
  const { id } = await api.createStory("North Light");
  await api.continueStory(id, directions[1]!, crypto.randomUUID(),
    { parentId: null, advisorDirections: [directions[0]!] }, () => {}, new AbortController().signal);
  capacity.model = "other";
  assert.equal((await api.getSettings()).effectiveProse.contextWindow, 8192);
});

providerTest("retrying a partial save keeps the discarded sibling selected", async (t) => {
  const { api, capacity } = await connect(t, () => assert.fail("unexpected generation"));
  capacity.slots = 2;
  const payload = linearPayload(["part"]);
  const store = storeOpenOn(payload, "part");
  let attempts = 0;
  const transport = fakeApi({
    getSettings: () => api.getSettings(),
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    continueStory: async (_id, _instruction, _genId, _target, onDelta) => {
      onDelta("The keeper took the key.");
      throw new ApiFailureError({
        kind: "plain", code: "provider_failure", message: "Timed out", status: 504, timeout: "provider-idle"
      });
    },
    loadStory: async () => payload,
    createNode: async (_id, body) => {
      if (++attempts === 1) throw new Error("disk full");
      return linearPayload(["part", "partial"], { nodeOverrides: { partial: { genId: body.genId! } } });
    }
  });
  store.set((state) => ({ ...state, connection: connectedState(transport.api) }));
  const { actions } = createActionsForStore(store);
  await actions.context.refreshRuntime();
  await actions.directions.suggest();
  for (const index of [0, 1]) actions.directions.change(index, { selected: true });
  await actions.directions.submit();
  assert.equal(store.get().generation.kind, "unsaved");
  await actions.generation.retrySave();
  assert.equal(store.get().generation.kind, "idle");
  assert.deepEqual(store.get().directions?.choices?.map((row) => row.selected), [true, false, false]);
  assert.equal(transport.continueCalls.length, 1);
});

providerTest("each Fact dropped by parallel requests is reported once", async (t) => {
  const { api, capacity } = await connect(t, (_, response) => stream(response, ["The keeper waited."]));
  capacity.slots = 3;
  const { id } = await api.createStory("North Light");
  await api.setFactsBudget(id, 32);
  const story = await api.createFact(id, { activation: "keyed", keys: ["key", "lock"], text: "Iron ".repeat(250) });
  const result = await api.continueStory(id, directions[2]!, crypto.randomUUID(),
    { parentId: null, advisorDirections: directions.slice(0, 2) }, () => {}, new AbortController().signal);
  assert.deepEqual(result?.droppedFacts.map((drop) => drop.factId), [story.facts[0]!.id]);
});

providerTest("the advisor group checks the current window before sending any prompt", async (t) => {
  const { api, capacity, requests } = await connect(t, (_, response) => stream(response, ["The keeper waited."]));
  capacity.slots = 2;
  const view = await api.getSettings();
  assert.ok(view.editable);
  assert.equal(view.effectiveProseSlots, 2);
  const { id } = await api.createStory("North Light");
  capacity.size = 1024;
  const target = { parentId: null, advisorDirections: ["go ".repeat(3000)] };
  await assert.rejects(api.continueStory(id, directions[1]!, crypto.randomUUID(), target,
    () => {}, new AbortController().signal), /context window/);
  await assert.rejects(api.continueStory(id, directions[1]!, crypto.randomUUID(), {
    ...target, alternative: { sourceId: "source", tokenIndex: 0, alternativeIndex: 1, token: "A" }
  }, () => {}, new AbortController().signal), /without a token alternative/);
  assert.equal(requests.length, 0);
});

for (const slots of [1, 2, 4]) {
  providerTest(`advisor continuations respect ${slots} llama.cpp slots and save in selection order`, async (t) => {
    let peak = 0;
    let active = 0;
    let suggestions = 0;
    const { api, capacity } = await connect(t, async (body, response) => {
      if (!body.stream) return void response.writeHead(404).end();
      const prompt = JSON.stringify(body.messages);
      const index = directions.findIndex((text) => prompt.includes(text));
      if (index < 0) {
        suggestions++;
        return stream(response, [directions.join("\n")]);
      }
      peak = Math.max(peak, ++active);
      // The first direction finishes last in each parallel group.
      await new Promise((resolve) => setTimeout(resolve, (3 - index) * 80));
      active--;
      stream(response, [`The keeper chose option ${index + 1}.`]);
    });
    const { id } = await api.createStory("North Light");
    const story = await api.createNode(id, { parentId: null, text: "The keeper stopped." });
    const parentId = story.path[0]!.id;
    const tagged = await api.putBookmark(id, parentId, "Keep", "Canon");
    const store = storeOpenOn(tagged, parentId);
    store.set((state) => ({ ...state, connection: connectedState(api) }));
    const { actions } = createActionsForStore(store);
    await actions.context.refreshRuntime();
    await actions.directions.suggest();
    assert.deepEqual(store.get().directions?.choices?.map((item) => item.direction), directions, toasts(store).join());
    // The writer changed the slot count after asking for suggestions.
    capacity.slots = slots;
    for (const index of directions.keys()) actions.directions.change(index, { selected: true });
    await actions.directions.submit();
    assert.equal(suggestions, 1);
    assert.equal(peak, Math.min(3, slots), toasts(store).join());
    const saved = await api.loadStory(id);
    assert.equal(saved.path.at(-1)?.instruction, directions[2]);
    const siblings = saved.nodes.filter((part) => part.parentId === parentId);
    assert.equal(siblings.length, 3);
    assert.equal(saved.tags.find((tag) => tag.status === "Canon")?.nodeId, siblings[0]!.id);
    const takes = [];
    for (const part of siblings) {
      takes.push((await api.switchLine(id, part.id)).path.at(-1)!);
      assert.equal((await api.getGenerationRecords(id, part.id)).length, 1);
    }
    assert.deepEqual(takes.map((part) => part.instruction), directions);
    assert.equal(new Set(takes.map((part) => part.genId)).size, 3);
    assert.equal(store.get().directions, null);
  });
}

providerTest("a failed parallel continuation leaves no sibling takes and keeps the choices for retry", async (t) => {
  const { api, capacity } = await connect(t, (body, response) => {
    const prompt = JSON.stringify(body.messages);
    if (prompt.includes(directions[0]!)) {
      response.writeHead(400).end(JSON.stringify({ error: { message: "Direction refused" } }));
    } else if (prompt.includes(directions[1]!)) stream(response, ["The keeper waited."]);
    else stream(response, [directions.join("\n")]);
  });
  capacity.slots = 2;
  const story = await api.createStory("North Light");
  const store = storeOpenOn(story, null);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.context.refreshRuntime();
  await actions.directions.suggest();
  for (const index of [0, 1]) actions.directions.change(index, { selected: true });
  await actions.directions.submit();
  assert.match(toasts(store).join(), /Direction refused/);
  assert.equal((await api.loadStory(story.id)).nodes.length, 0);
  assert.deepEqual(store.get().directions?.choices?.map((choice) => choice.selected), [true, true, false]);
});
