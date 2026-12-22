import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { createDurableMutationId } from "../shared/durable-mutation-id.js";
import { settingsProviderProbeTarget } from "../shared/settings-provider-probe.js";
import { settingsTextDraftForView } from "../shared/settings-text-draft.js";
import { contextWindowWarning } from "../shared/settings-save-document.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream } from "./provider-http-fixture.js";
import { connectedState, createActionsForStore, storeOpenOn, toasts } from "./web-story-fixtures.js";

async function connect(t: TestContext, reply: Parameters<typeof fakeModel>[1], manual?: number) {
  const capacity = { size: 8192, slots: 1, props: true, model: "test-model" };
  const model = await fakeModel(t, reply, undefined, (path) => {
    if (path === "/v1/models") return { data: [{
      id: capacity.model, owned_by: "llamacpp", meta: { n_ctx: capacity.size, n_ctx_train: 262144 }
    }] };
    if (path === "/props" && capacity.props) {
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
  capacity.model = "other";
  capacity.props = true;
  capacity.size = 2048;
  assert.equal((await api.probeContextWindow(target)).contextWindow, null);
});

providerTest("llama.cpp limits the meter and admission, preserves manual settings and warns only above capacity", async (t) => {
  const { api, capacity, requests } = await connect(t, (_, response) => stream(response, ["The door opened."]), 16384);
  const view = await api.getSettings();
  const draft = settingsTextDraftForView(view);
  assert.equal(draft.generation.contextWindow, 16384);
  assert.match(contextWindowWarning(draft) ?? "", /8,192/);
  assert.equal(view.effectiveProse.contextWindow, 8192);
  const { id } = await api.createStory("North Light");
  await assert.rejects(api.continueStory(id, "go ".repeat(12000), crypto.randomUUID(), { parentId: null },
    () => {}, new AbortController().signal), /context window/);
  assert.equal(requests.length, 0);
  capacity.size = 32768;
  const larger = await api.getSettings();
  assert.equal(larger.effectiveProse.contextWindow, 16384);
  assert.equal(contextWindowWarning(settingsTextDraftForView(larger)), null);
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
  assert.equal(store.get().context.projection?.contextWindow, 4096);
  assert.equal(requests.filter((body) => body.stream).length, 1);
});
