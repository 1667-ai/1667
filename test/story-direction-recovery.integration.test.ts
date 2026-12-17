import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import type { StoryPayload } from "../shared/types.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream } from "./provider-http-fixture.js";
import { connectedState, createActionsForStore, storeOpenOn, toasts } from "./web-story-fixtures.js";

async function setup(t: TestContext) {
  let takes = 0;
  const model = await fakeModel(t, async (body, response) => {
    const marker = /\[\[summary-complete-[a-f0-9]+\]\]/.exec(JSON.stringify(body.messages))?.[0];
    if (marker) return stream(response, ["The boat returned empty.\n", marker]);
    if (body.max_tokens === 256) return stream(response, ["Hide the key.\nLight the lamp.\nOpen the gate."]);
    if (await fixture.onTake(++takes) === "refuse") {
      response.writeHead(400).end();
      return;
    }
    stream(response, [`The keeper waited for boat number ${takes}.`]);
  });
  const base = await currentDataFormatTestApp(t, { ...modelSettings(model.baseUrl), maxTokens: 512 }, "1667-directions-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  const writer = createApi(base, undefined, attach);
  const { id } = await api.createStory("North Light");
  const root = await api.createNode(id, { parentId: null, text: "The keeper went to sea." });
  const fixture = {
    api, writer, id, root, get takes() { return takes; }, requests: model.requests,
    onTake: async (_number: number): Promise<void | "refuse"> => {},
    async open(payload: StoryPayload = root) {
      const store = storeOpenOn(payload, root.path[0]!.id);
      store.set((state) => ({ ...state, connection: connectedState(api) }));
      const { actions: { directions } } = createActionsForStore(store);
      await directions.suggest();
      assert.equal(store.get().directions?.choices?.length, 3, toasts(store).join());
      for (const index of [0, 1, 2]) directions.change(index, { selected: true });
      return { store, directions };
    }
  };
  return fixture;
}

providerTest("a newly created Fact remains valid for the whole sibling batch without a reload", async (t) => {
  const app = await setup(t);
  const payload = await app.api.createFact(app.id, { text: "The keeper has the key." });
  const { directions, store } = await app.open(payload);
  await directions.submit();
  assert.equal(app.takes, 3, toasts(store).join());
  assert.equal((await app.api.loadStory(app.id)).nodes.length, 4);
});

providerTest("stale prose reloads without a utility charge and the next request uses the edit", async (t) => {
  const app = await setup(t);
  const store = storeOpenOn(app.root, app.root.path[0]!.id);
  store.set((state) => ({ ...state, connection: connectedState(app.api) }));
  const { actions: { directions } } = createActionsForStore(store);
  await app.writer.loadStory(app.id);
  await app.writer.editNode(app.id, app.root.path[0]!, { text: "The keeper stayed inland." });
  await directions.suggest();
  assert.equal(app.requests.length, 0);
  assert.equal(store.get().directions, null);
  const story = store.get().story;
  assert.equal(story.kind, "loaded");
  assert.equal(story.payload.path[0]?.text, "The keeper stayed inland.");
  await directions.suggest();
  assert.equal(app.requests.length, 1);
  assert.match(JSON.stringify(app.requests[0]!.messages), /stayed inland/);
});

providerTest("editing the first sibling while the second streams keeps the edit active and skips the third", async (t) => {
  const app = await setup(t);
  app.onTake = async (number) => {
    if (number !== 2) return;
    const current = await app.writer.loadStory(app.id);
    await app.writer.editNode(app.id, current.path.at(-1)!, { text: "The keeper lit the lamp." });
  };
  const { directions } = await app.open();
  await directions.submit();
  const saved = await app.api.loadStory(app.id);
  assert.equal(saved.path.at(-1)?.text, "The keeper lit the lamp.");
  assert.equal(saved.nodes.length, 3);
  assert.equal(app.takes, 2);
});

providerTest("the map notice identifies a single take saved off the edited line", async (t) => {
  const app = await setup(t);
  app.onTake = async () => {
    const current = await app.writer.loadStory(app.id);
    await app.writer.editNode(app.id, current.path[0]!, { text: "The keeper stayed ashore." });
  };
  const { store, directions } = await app.open();
  for (const index of [1, 2]) directions.change(index, { selected: false });
  await directions.submit();
  const story = store.get().story;
  assert.equal(story.kind, "loaded");
  assert.equal(story.payload.path.at(-1)?.text, "The keeper stayed ashore.");
  assert.equal(story.payload.nodes.length, 2);
  assert.match(story.announcement ?? "", /map/i);
  assert.match(toasts(store).at(-1) ?? "", /map/i);
});

providerTest("returning from the library after a chapter summary edit blocks the remaining directions", async (t) => {
  const app = await setup(t);
  const { breakId } = await app.api.createChapterBreak(app.id, app.root.path[0]!.id);
  const story = await app.api.summarizeChapter(app.id, breakId);
  const { store, directions } = await app.open(story);
  app.onTake = async (number) => {
    if (number !== 1) return;
    store.set((state) => ({ ...state, route: { kind: "library" } }));
    const current = await app.writer.loadStory(app.id);
    const summary = current.nodes.find((node) => node.chapterBreakId === breakId)!;
    await app.writer.editChapterSummary(app.id, summary.id, "The boat sank.", summary.text!);
  };
  await directions.submit();
  const payload = await app.api.loadStory(app.id);
  const reloaded = storeOpenOn(payload, payload.path.at(-1)!.id).get().story;
  store.set((state) => ({ ...state, route: { kind: "story", id: app.id }, story: reloaded }));
  assert.equal(store.get().directions?.choices?.[1]?.selected, true);
  await directions.submit();
  assert.equal(app.takes, 1);
});

providerTest("after a refusal in the library the writer can retry on the unchanged story", async (t) => {
  const app = await setup(t);
  const { store, directions } = await app.open();
  app.onTake = async (number) => {
    if (number !== 2) return;
    store.set((state) => ({ ...state, route: { kind: "library" } }));
    return "refuse";
  };
  await directions.submit();
  const payload = await app.api.loadStory(app.id);
  const story = storeOpenOn(payload, payload.path.at(-1)!.id).get().story;
  store.set((state) => ({ ...state, route: { kind: "story", id: app.id }, story }));
  assert.deepEqual(store.get().directions?.choices?.map((row) => row.selected), [false, true, true]);
  await directions.submit();
  assert.equal(app.takes, 4, toasts(store).join());
  assert.equal((await app.api.loadStory(app.id)).nodes.length, 4);
});
