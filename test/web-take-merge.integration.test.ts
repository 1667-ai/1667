import assert from "node:assert/strict";
import { test } from "node:test";
import type { TakeComparison } from "../shared/take-merge.js";
import {
  connectedState, createActionsForStore, deferred, fakeApi, linearPayload, lostAnswer, storeOpenOn, stub
} from "./web-story-fixtures.js";

function siblings(storyId: string) {
  const story = linearPayload(["first"], { storyId });
  return { ...story, nodes: [...story.nodes, stub("second", null, "Another beginning.")] };
}

test("a late comparison cannot replace the results or clear the request for another story", async () => {
  const first = deferred<TakeComparison>();
  const second = deferred<TakeComparison>();
  const { api } = fakeApi({ methods: {
    compareTakes: (id: string) => id === "one" ? first.promise : second.promise
  } });
  const store = storeOpenOn(siblings("one"), "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Use the ferry from A." });
  const previous = takeMerge.run("compare");
  const { route, story } = storeOpenOn(siblings("two"), "first").get();
  store.set((state) => ({ ...state, route, story }));
  takeMerge.open();
  const next = takeMerge.run("compare");
  first.resolve({ events: "Old event", tone: "Light", facts: "None" });
  await previous;
  assert.equal(store.get().takeMerge?.comparison, undefined);
  assert.equal(store.get().takeMerge?.pending, "compare");
  second.resolve({ events: "New event", tone: "Dark", facts: "None" });
  await next;
  assert.equal(store.get().takeMerge?.comparison?.events, "New event");
  const original = storeOpenOn(siblings("one"), "first").get();
  store.set((state) => ({ ...state, route: original.route, story: original.story }));
  assert.equal(store.get().takeMerge?.instruction, "Use the ferry from A.");
  assert.equal(store.get().takeMerge?.pending, undefined);
  assert.equal(store.get().takeMerge?.comparison, undefined);
});

test("a lost response keeps the merge draft until the saved generation appears", async () => {
  const initial = siblings("one");
  const { api, continueCalls } = fakeApi({
    continueStory: async () => { throw lostAnswer(); }, loadStory: async () => initial
  });
  const store = storeOpenOn(initial, "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge, story } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Keep both departures." });
  await takeMerge.run("write");
  assert.equal(store.get().takeMerge?.instruction, "Keep both departures.");
  await takeMerge.run("write");
  assert.equal(continueCalls.length, 1);
  story.adoptPayload("one", linearPayload(["third"], {
    storyId: "one", nodeOverrides: { third: { genId: continueCalls[0]!.genId } }
  }));
  assert.equal(store.get().takeMerge, null);
});
