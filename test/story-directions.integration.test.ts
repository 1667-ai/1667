import assert from "node:assert/strict";
import test from "node:test";
import { createApi } from "../client/http-api.js";
import { ApiFailureError } from "../client/api-error.js";
import { attachHttpServer } from "../client/http-attach.js";
import { createDurableMutationId } from "../shared/durable-mutation-id.js";
import { unsavedWork } from "../web/src/app/unsaved-work.js";
import {
  currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream
} from "./provider-http-fixture.js";
import {
  connectedState, createActionsForStore, deferred, fakeApi, linearPayload, lostAnswer, providerFailure, storeOpenOn, toasts
} from "./web-story-fixtures.js";

const directions = [
  "Have the keeper hide the key.",
  "Reveal a signal from the shore.",
  "Let the thief return the lantern."
];

providerTest("advisors use one utility request and Continue writes the selected sibling takes", async (t) => {
  const model = await fakeModel(t, (body, response) => {
    if (body.temperature === 0.3) {
      stream(response, directions.map((text, index) => `${index + 1}. ${text}\n`));
    } else {
      stream(response, ["The keeper waited by the sea."]);
    }
  });
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), maxTokens: 512 }, "1667-advisors-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const view = await api.getSettings();
  assert.ok(view.editable);
  const mutationId = createDurableMutationId();
  const defaults = "Historian\nPoet\nDetective";
  const document = view.document;
  const profile = document.profiles[document.routing.default]!;
  const connectionId = document.models[profile.modelId]!.connectionId;
  await api.saveSettings({
    transportOperationId: `fixture:${mutationId}`, mutationId, expectedStateGeneration: view.stateGeneration,
    document: {
      ...document,
      connections: { ...document.connections,
        [connectionId]: { ...document.connections[connectionId]!, preset: "llama-cpp" } },
      writing: { ...document.writing, advisorDescriptions: defaults },
      routing: { ...document.routing, utility: "utility" },
      profiles: { ...document.profiles, utility: { ...profile, name: "Utility", temperature: 0.3, maxOutputTokens: 1024 } }
    }
  });
  assert.equal((await api.getSettings()).activeWriting.advisorDescriptions, defaults);
  const { id } = await api.createStory("North Light");
  const root = await api.createNode(id, { parentId: null, text: "The keeper locked the tower." });
  const parentId = root.path[0]!.id;
  await api.setAuthorsNote(id, "Keep the crossing secret.");
  await api.createNode(id, { parentId, text: "Later prose on a different branch." });
  const overrides = "Plot editor\nMystery reader\nDissenter";
  await api.setStoryAdvisors(id, overrides);
  const before = await api.loadStory(id);
  assert.equal(before.advisorDescriptions, overrides);
  const store = storeOpenOn(before, parentId);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  assert.deepEqual(store.get().directions?.choices?.map((choice) => choice.direction), directions, toasts(store).join());
  assert.equal(model.requests.length, 1);
  const prompt = JSON.stringify(model.requests[0]!.messages);
  assert.match(prompt, /The keeper locked the tower/);
  const messages = model.requests[0]!.messages as Array<{ role: string; content: string }>;
  assert.equal(messages.at(-1)?.role, "user");
  assert.match(messages.at(-1)!.content, /Keep the crossing secret\./);
  assert.doesNotMatch(prompt, /Later prose|Historian/);
  for (const advisor of overrides.split("\n")) assert.ok(prompt.includes(advisor));
  assert.equal(model.requests[0]!.temperature, 0.3);
  assert.equal(model.requests[0]!.max_tokens, 1024);
  assert.deepEqual(model.requests[0]!.chat_template_kwargs, { enable_thinking: false });
  assert.deepEqual((await api.loadStory(id)).aggregateVersion, before.aggregateVersion);

  const edited = "Hide the key in the clock.";
  actions.directions.change(0, { selected: true, direction: edited });
  actions.directions.change(2, { selected: true });
  await actions.directions.submit();
  assert.equal(model.requests.length, 3, toasts(store).join());
  const saved = await api.loadStory(id);
  assert.equal(saved.nodes.length, 4);
  assert.equal(saved.path.length, 2);
  assert.equal(saved.path.at(-1)?.instruction, directions[2]);
  assert.equal(saved.nodes.filter((part) => part.parentId === parentId).length, 3);
  assert.match(JSON.stringify(model.requests[1]!.messages), /Hide the key in the clock/);
  assert.doesNotMatch(JSON.stringify(model.requests[2]!.messages), /keeper waited|Hide the key|Later prose/);
  assert.equal(model.requests[2]!.temperature, 0);
  assert.equal(model.requests[1]!.chat_template_kwargs, undefined);
  await api.setStoryAdvisors(id, "");
  const restored = await api.suggestDirections(id, parentId, new AbortController().signal);
  assert.deepEqual(restored.map((choice) => choice.advisor), defaults.split("\n"));
});

providerTest("advisors see the same chapter summary that replaces prose for Continue", async (t) => {
  const model = await fakeModel(t, (body, response) => {
    const marker = /\[\[summary-complete-[a-f0-9]+\]\]/.exec(JSON.stringify(body.messages))?.[0];
    stream(response, [marker ? `The boat returned empty.\n${marker}` : directions.join("\n")]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-advisors-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const root = await api.createNode(id, { parentId: null, text: "The keeper went to sea." });
  const parent = root.path[0]!.id;
  const { breakId } = await api.createChapterBreak(id, parent);
  await api.summarizeChapter(id, breakId);
  await api.suggestDirections(id, parent, new AbortController().signal);
  const prompt = JSON.stringify(model.requests.at(-1)!.messages);
  assert.match(prompt, /boat returned empty/);
  assert.doesNotMatch(prompt, /keeper went to sea/);
});

providerTest("advisors retain recent prose when an optional Fact would crowd it out", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, [directions.join("\n")]));
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), contextWindow: 1024 }, "1667-advisors-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const part = await api.createNode(id, { parentId: null, text: "The keeper went to sea. " + "The tide rose. ".repeat(28) });
  await api.createFact(id, { text: "Optional background. " + "x".repeat(2312), priority: "low" });
  await api.suggestDirections(id, part.path[0]!.id, new AbortController().signal);
  const prompt = JSON.stringify(model.requests[0]!.messages);
  assert.match(prompt, /keeper went to sea/);
  assert.doesNotMatch(prompt, /Optional background/);
});

providerTest("a truncated third line cannot be used as a direction", async (t) => {
  const model = await fakeModel(t, (_, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const delta = { content: directions.slice(0, 2).join("\n") + "\nReveal the" };
    response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`);
  });
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), maxTokens: 1024 }, "1667-advisors-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const view = await api.getSettings();
  assert.ok(view.editable);
  const doc = view.document;
  const modelId = doc.profiles[doc.routing.default]!.modelId;
  const target = doc.models[modelId]!;
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    transportOperationId: `fixture:${mutationId}`, mutationId, expectedStateGeneration: view.stateGeneration,
    document: { ...doc, models: { ...doc.models, [modelId]: {
      ...target, overrides: { ...target.overrides, maxOutputTokens: 128 }
    } } }
  });
  const { id } = await api.createStory("North Light");
  await assert.rejects(api.suggestDirections(id, null, new AbortController().signal), /output limit.*requested 128.*Max tokens.*model/i);
  assert.equal(model.requests.length, 1);
  assert.equal(model.requests[0]!.max_tokens, 128);
});

providerTest("invalid suggestions and a dismissed review leave an empty story unchanged", async (t) => {
  const valid = ["Have Dr. Bell find the key.", "Let Prof. Hart open the tower.", "Send Ms. Reed to the shore."];
  const replies = ["Only one idea.", "One. Two.\nThree.\nFour.", "2. Wait.\n1. Go.\n3. Hide.",
    "1. Wait.\n1. Go.\n3. Hide.", valid.join("\n")];
  const model = await fakeModel(t, (_, response) => stream(response, [replies.shift()!]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-advisors-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const story = await api.createStory("The Boat");
  await assert.rejects(api.setStoryAdvisors(story.id, "Only one"), /three advisor/i);
  const store = storeOpenOn(story, null);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  for (let i = 0; i < 4; i++) {
    await actions.directions.suggest();
    assert.equal(store.get().directions?.choices, null);
    assert.match(store.get().directions?.error ?? "", /three different/);
  }
  await actions.directions.suggest();
  assert.deepEqual(store.get().directions?.choices?.map((row) => row.direction), valid);
  await actions.directions.submit();
  actions.directions.close();
  assert.equal(model.requests.length, 5);
  assert.deepEqual(await api.loadStory(story.id), story);
});

providerTest("Stop during the first take skips the remaining directions", async (t) => {
  const started = deferred<void>();
  const model = await fakeModel(t, (_, response) => {
    if (model.requests.length === 1) return stream(response, [directions.join("\n")]);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    started.resolve();
  });
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), maxTokens: 512 }, "1667-advisors-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const story = await api.createStory("The Boat");
  const store = storeOpenOn(story, null);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  assert.equal(store.get().directions?.choices?.length, 3, toasts(store).join());
  for (const index of [0, 1, 2]) actions.directions.change(index, { selected: true });
  const writing = actions.directions.submit();
  await started.promise;
  await assert.rejects(api.suggestDirections(story.id, null, new AbortController().signal), { code: "resource_busy" });
  assert.equal(actions.generation.stop(), true);
  await writing;
  assert.equal(model.requests.length, 2);
  assert.equal((await api.loadStory(story.id)).nodes.length, 0);
});

providerTest("a failed sibling keeps the edited directions and retries only unfinished takes", async (t) => {
  let takes = 0;
  const model = await fakeModel(t, (_, response) => {
    if (model.requests.length === 1) return stream(response, [directions.join("\n")]);
    if (++takes === 2) {
      response.writeHead(400).end();
      return;
    }
    stream(response, ["The keeper waited by the sea."]);
  });
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), maxTokens: 512 }, "1667-advisors-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const story = await api.createStory("North Light");
  const store = storeOpenOn(story, null);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  actions.directions.change(0, { selected: true });
  const edit = "Reveal the lost chart.";
  actions.directions.change(1, { selected: true, direction: edit });
  actions.directions.change(2, { selected: true });
  await actions.directions.submit();
  const choices = store.get().directions?.choices;
  assert.deepEqual(choices?.map((choice) => choice.selected), [false, true, true], toasts(store).join());
  assert.equal(choices?.[1]?.direction, edit);
  await actions.directions.submit();
  assert.equal(store.get().directions, null);
  assert.equal(model.requests.length, 5);
  const saved = await api.loadStory(story.id);
  assert.deepEqual(saved.nodes.map((node) => node.parentId), [null, null, null]);
  assert.match(JSON.stringify(model.requests[3]!.messages), /lost chart/);
});

test("a timeout keeps the partial take and offers only remaining directions for retry", async () => {
  const store = storeOpenOn(linearPayload(["part"]), "part");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    continueStory: async (_id, instruction, genId, _target, onDelta) => {
      if (instruction === directions[0]) {
        onDelta("The keeper took the key.");
        throw new ApiFailureError({
          kind: "plain", code: "provider_failure", message: "Timed out", status: 504, timeout: "provider-idle"
        });
      }
      return { payload: linearPayload(["part", "second"], { nodeOverrides: { second: { genId } } }) };
    },
    createNode: async (_id, body) => linearPayload(["part", "partial"], {
      nodeOverrides: { partial: { genId: body.genId! } }
    })
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  for (const index of [0, 1]) actions.directions.change(index, { selected: true });
  await actions.directions.submit();
  assert.deepEqual(store.get().directions?.choices?.map((row) => row.selected), [false, true, false]);
  await actions.directions.submit();
  assert.deepEqual(continueCalls.map((call) => call.instruction), directions.slice(0, 2));
  assert.deepEqual(continueCalls.map((call) => call.target), [{ parentId: "part" }, { parentId: "part" }]);
});

test("moving focus during a refusal keeps the original parent for a retry", async () => {
  const payload = linearPayload(["parent", "later"]);
  const store = storeOpenOn(payload, "parent");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    loadStory: async () => payload,
    continueStory: async (_id, _instruction, genId) => {
      if (continueCalls.length === 1) {
        actions.story.focusPart("later");
        throw providerFailure("Request refused.");
      }
      return { payload: linearPayload(["parent", "new"], { nodeOverrides: { new: { genId } } }) };
    }
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  actions.directions.change(0, { selected: true });
  await actions.directions.submit();
  await actions.directions.submit();
  assert.deepEqual(continueCalls.map((call) => call.target), [{ parentId: "parent" }, { parentId: "parent" }]);
});

test("a disconnected batch keeps unsent edits and never automatically retries an uncertain take", async () => {
  const payload = linearPayload(["parent"]);
  const store = storeOpenOn(payload, "parent");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    loadStory: async () => payload,
    continueStory: async (_id, _instruction, genId) => {
      if (continueCalls.length === 1) {
        store.set((state) => ({ ...state, connection: { kind: "closed", message: "Connection lost" } }));
        throw new Error("Lost connection.");
      }
      return { payload: linearPayload(["parent", "new"], { nodeOverrides: { new: { genId } } }) };
    }
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  const edit = "Put the key in the clock.";
  actions.directions.change(0, { selected: true });
  actions.directions.change(1, { selected: true, direction: edit });
  await actions.directions.submit();
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  assert.equal(continueCalls.length, 1);
  assert.equal(store.get().directions?.choices?.[1]?.direction, edit);
  await actions.directions.submit();
  assert.deepEqual(continueCalls.map((call) => call.instruction), [directions[0], edit]);
});

test("a draft for the first part prevents a paid advisor request", async () => {
  const store = storeOpenOn(linearPayload([], { storyId: "constructor" }), null);
  const { api, calls } = fakeApi();
  const { actions } = createActionsForStore(store);
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  assert.equal(store.get().directions, null);
  actions.editor.openWrite(null);
  actions.editor.setText("Keep this opening.");
  await actions.directions.suggest();
  assert.equal(store.get().directions, null);
  assert.ok(!calls.includes("suggestDirections"));
});

test("restoring a review cannot silently apply it to a newer story", async () => {
  const payload = linearPayload(["parent"]);
  const before = { ...payload, aggregateVersion: { kind: "v6" as const, revision: "00000000000000000001" } };
  const store = storeOpenOn(before, "parent");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) }
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  actions.directions.change(0, { selected: true });
  store.set((state) => ({ ...state, route: { kind: "library" } }));
  const after = { ...payload, aggregateVersion: { kind: "v6" as const, revision: "00000000000000000002" } };
  store.set((state) => ({ ...state, route: { kind: "story", id: after.id }, story: storeOpenOn(after, "parent").get().story }));
  await actions.directions.submit();
  assert.equal(continueCalls.length, 0);
  assert.equal(store.get().directions?.inactive, true);
  assert.match(toasts(store).at(-1)!, /Story changed/);
});

test("a disconnect during preparation keeps the unsent direction checked", async () => {
  const store = storeOpenOn(linearPayload(["part"]), "part");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    getSettings: async () => {
      store.set((state) => ({ ...state, connection: { kind: "closed", message: "Disconnected." } }));
      throw new Error("Disconnected.");
    }
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  actions.directions.change(0, { selected: true });
  await actions.directions.submit();
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  assert.equal(continueCalls.length, 0);
  assert.equal(store.get().directions?.choices?.[0]?.selected, true);
});

for (const interruption of ["library", "disconnect", "uncertain reply"] as const) {
  test(`an edited batch resumes beside a saved root after ${interruption}`, async () => {
    let payload = linearPayload([]);
    const store = storeOpenOn(payload, null);
    const { api, continueCalls } = fakeApi({
      methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
      loadStory: async () => payload,
      continueStory: async (_id, _instruction, genId) => {
        payload = linearPayload([genId], { nodeOverrides: { [genId]: { genId } } });
        if (continueCalls.length === 1) {
          if (interruption === "library") {
            store.set((state) => ({ ...state, route: { kind: "library" } }));
          } else if (interruption === "uncertain reply") {
            throw lostAnswer();
          } else {
            store.set((state) => ({ ...state, connection: { kind: "closed", message: "Connection lost" } }));
            throw new Error("Lost confirmation.");
          }
        }
        return { payload };
      }
    });
    store.set((state) => ({ ...state, connection: connectedState(api) }));
    const { actions } = createActionsForStore(store);
    await actions.directions.suggest();
    const edit = "Let the thief return with the chart.";
    actions.directions.change(0, { selected: true });
    actions.directions.change(1, { selected: true, direction: edit });
    await actions.directions.submit();
    assert.equal(continueCalls.length, 1);
    store.set((state) => ({ ...state, connection: connectedState(api), route: { kind: "story", id: payload.id } }));
    await actions.story.load(payload.id);
    assert.equal(store.get().directions?.choices?.[1]?.direction, edit);
    await actions.directions.submit();
    assert.deepEqual(continueCalls.map((call) => call.instruction), [directions[0], edit]);
    assert.deepEqual(continueCalls.map((call) => call.target), [{ parentId: null }, { parentId: null }]);
  });
}

test("viewing the story map while writing does not cancel the other selected takes", async () => {
  const store = storeOpenOn(linearPayload(["part"]), "part");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    continueStory: async (id, _instruction, genId) => {
      store.set((state) => ({ ...state, route: { kind: "story", id, map: true } }));
      return { payload: linearPayload(["part", genId], { nodeOverrides: { [genId]: { genId } } }) };
    }
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  for (const index of [0, 1]) actions.directions.change(index, { selected: true });
  await actions.directions.submit();
  assert.deepEqual(continueCalls.map((call) => call.instruction), directions.slice(0, 2));
  assert.deepEqual(continueCalls.map((call) => call.target), [{ parentId: "part" }, { parentId: "part" }]);
});

test("after a lost second request the last confirmed revision and only unsent edits survive", async () => {
  const version = (n: number) => ({ kind: "v6" as const, revision: String(n).padStart(20, "0") });
  let payload = { ...linearPayload([]), aggregateVersion: version(1) };
  const store = storeOpenOn(payload, null);
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    loadStory: async () => payload,
    continueStory: async (_id, _instruction, genId) => {
      if (continueCalls.length === 2) {
        payload = { ...payload, aggregateVersion: version(3) };
        throw lostAnswer();
      }
      payload = { ...linearPayload([genId], { nodeOverrides: { [genId]: { genId } } }),
        aggregateVersion: version(continueCalls.length + 1) };
      return { payload };
    }
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  actions.directions.change(0, { selected: true, direction: "Edit one." });
  actions.directions.change(1, { selected: true });
  actions.directions.change(2, { selected: true, direction: "Edit three." });
  await actions.directions.submit();
  const s = store.get();
  const unsaved = unsavedWork(s.editor, s.compose, s.facts, s.notes, s.settings, s.aside, s.storyListDrafts, s.directions);
  assert.deepEqual(unsaved.map((item) => item.text), ["Edit three."]);
  await actions.directions.submit();
  assert.deepEqual(continueCalls.map((call) => call.instruction), ["Edit one.", directions[1], "Edit three."]);
  assert.deepEqual(continueCalls[2]!.target, { parentId: null });
});

test("editing the reviewed parent during generation stops the next paid request", async () => {
  const store = storeOpenOn(linearPayload(["part"]), "part");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    continueStory: async (_id, _instruction, genId) => ({
      payload: linearPayload(["part", genId], { nodeOverrides: {
        part: { text: "A new scene." }, [genId]: { genId }
      } })
    })
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  for (const index of [0, 1]) actions.directions.change(index, { selected: true });
  await actions.directions.submit();
  assert.equal(continueCalls.length, 1);
  assert.equal(store.get().directions?.choices?.[1]?.direction, directions[1]);
});

test("a different active sibling ends the batch without changing the other window's choice", async () => {
  const store = storeOpenOn(linearPayload(["part"]), "part");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    continueStory: async () => ({ payload: linearPayload(["part", "different"]) })
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  for (const index of [0, 1]) actions.directions.change(index, { selected: true });
  actions.directions.change(1, { direction: "Please keep this edit." });
  await actions.directions.submit();
  assert.equal(continueCalls.length, 1);
  assert.equal(store.get().directions?.choices?.[1]?.direction, "Please keep this edit.");
  await actions.directions.submit();
  assert.equal(continueCalls.length, 1);
});

test("a refusal that reloads another line preserves edits without overriding the new line", async () => {
  const store = storeOpenOn(linearPayload(["part", "a"]), "part");
  const { api, continueCalls } = fakeApi({
    methods: { suggestDirections: () => directions.map((direction) => ({ direction, advisor: "Reader" })) },
    continueStory: async () => { throw providerFailure("Request refused."); },
    loadStory: async () => linearPayload(["part", "b"])
  });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  await actions.directions.suggest();
  actions.directions.change(0, { selected: true, direction: "Keep this edit." });
  await actions.directions.submit();
  assert.equal(store.get().directions?.choices?.[0]?.direction, "Keep this edit.");
  await actions.directions.submit();
  assert.equal(continueCalls.length, 1);
});

test("leaving the story cancels advisor work and a late answer cannot reopen the dialog", async () => {
  const answer = deferred<unknown>();
  const store = storeOpenOn(linearPayload(["part"]), "part");
  let signal: AbortSignal | undefined;
  const { api } = fakeApi({ methods: {
    suggestDirections: (_story: string, _parent: string, active: AbortSignal) => {
      signal = active;
      return answer.promise;
    }
  } });
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);
  const pending = actions.directions.suggest();
  store.set((state) => ({ ...state, route: { kind: "library" } }));
  assert.equal(signal?.aborted, true);
  assert.equal(store.get().directions, null);
  answer.resolve(directions.map((direction) => ({ advisor: "Reader", direction })));
  await pending;
  assert.equal(store.get().directions, null);
});
