import assert from "node:assert/strict";
import { test } from "node:test";
import type { TakeComparison } from "../shared/take-merge.js";
import {
  connectedState, createActionsForStore, deferred, fakeApi, linearPayload, lostAnswer, plainFailure, storeOpenOn, stub, waitFor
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

test("a lost response after Stop blocks a duplicate even when another line becomes active", async () => {
  const initial = siblings("one");
  const { api, continueCalls } = fakeApi({
    continueStory: async (_id, _text, _gen, _target, _delta, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(lostAnswer()))),
    loadStory: async () => initial,
    methods: { compareTakes: async () => ({ events: "Old event", tone: "Light", facts: "None" }) }
  });
  const store = storeOpenOn(initial, "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge, generation, story } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ mode: "synthesize" });
  await takeMerge.run("compare");
  const write = takeMerge.run("write");
  await waitFor(() => continueCalls.length === 1);
  generation.stop();
  await write;
  assert.match(store.get().takeMerge?.error ?? "", /Check the map/);
  await takeMerge.run("write");
  assert.equal(continueCalls.length, 1);
  story.adoptPayload("one", linearPayload(["second"], { storyId: "one" }));
  assert.match(store.get().takeMerge?.error ?? "", /Check the map/);
  assert.equal(store.get().takeMerge?.comparison, undefined);
});

for (const mode of ["merge", "synthesize"] as const) {
  test(mode + " keeps the draft after Stop in another story", async () => {
    const initial = siblings("one");
    const comparison = { events: "A departs", tone: "Light", facts: "None" };
    const { api, continueCalls } = fakeApi({
      continueStory: async (_id, _text, _gen, _target, _delta, signal) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve(null))),
      methods: { compareTakes: async () => comparison },
      loadStory: async () => initial
    });
    const store = storeOpenOn(initial, "first");
    store.set((state) => ({ ...state, connection: connectedState(api) }));
    const { actions: { takeMerge, generation } } = createActionsForStore(store);
    takeMerge.open();
    const instruction = mode === "merge" ? "Keep both departures." : "";
    takeMerge.change({ mode, instruction });
    await takeMerge.run("compare");
    const write = takeMerge.run("write");
    await waitFor(() => continueCalls.length === 1);
    const visit = (id: string) => {
      const { route, story } = storeOpenOn(siblings(id), "first").get();
      store.set((state) => ({ ...state, route, story }));
    };
    visit("two");
    generation.stop();
    await write;
    assert.equal(store.get().takeMerge, null);
    visit("one");
    assert.equal(store.get().takeMerge?.instruction, instruction);
    assert.equal(store.get().takeMerge?.mode, mode);
    assert.deepEqual(store.get().takeMerge?.comparison, comparison);
  });
}

test("retrying a failed reload after an empty Stop reopens the instruction for editing", async () => {
  const initial = siblings("one");
  let reloads = 0;
  const { api, continueCalls } = fakeApi({
    continueStory: async (_id, _text, _gen, _target, _delta, signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve(null))),
    loadStory: async () => {
      if (++reloads === 1) throw new Error("Offline");
      return initial;
    }
  });
  const store = storeOpenOn(initial, "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge, generation } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Keep both departures." });
  const write = takeMerge.run("write");
  await waitFor(() => continueCalls.length === 1);
  generation.stop();
  await write;
  assert.equal(store.get().generation.kind, "unsaved");
  await generation.retrySave();
  assert.equal(store.get().generation.kind, "idle");
  assert.equal(store.get().takeMerge?.instruction, "Keep both departures.");
  assert.equal(store.get().takeMerge?.pendingGenId, undefined);
  takeMerge.select("takeA", "second");
  assert.equal(store.get().takeMerge?.takeA, "second");
  assert.equal(continueCalls.length, 1);
});

test("a restored comparison waits for another model request and uses the refreshed revision", async () => {
  const initial = { ...siblings("one"), aggregateVersion: { kind: "v6" as const, revision: "00000000000000000001" } };
  const latest = { ...initial, aggregateVersion: { kind: "v6" as const, revision: "00000000000000000002" } };
  const versions: string[] = [];
  const { api } = fakeApi({ methods: {
    compareTakes: async (_id: string, _pair: unknown, _signal: AbortSignal, version: { revision: string }) => {
      versions.push(version.revision);
      return { events: "New event", tone: "Light", facts: "None" };
    }
  } });
  const store = storeOpenOn(initial, "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Keep both departures." });
  const other = storeOpenOn(siblings("two"), "first").get();
  const back = storeOpenOn(latest, "first").get();
  store.set((state) => ({ ...state, route: other.route, story: other.story }));
  store.set((state) => ({ ...state, route: back.route, story: back.story,
    notes: { ...state.notes, naming: { storyId: "two", storyTitle: "North Light" } } }));
  await takeMerge.run("compare");
  assert.equal(versions.length, 0);
  assert.match(store.get().takeMerge?.error ?? "", /naming/i);
  store.set((state) => ({ ...state, notes: { ...state.notes, naming: null } }));
  await takeMerge.run("compare");
  assert.deepEqual(versions, [latest.aggregateVersion.revision]);
});

test("the restored merge dialog explains a refused request", async () => {
  const initial = siblings("one");
  const { api } = fakeApi({
    continueStory: async () => { throw plainFailure("provider_failure", "Shorten the instruction.", 422); },
    loadStory: async () => initial
  });
  const store = storeOpenOn(initial, "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Keep both departures." });
  await takeMerge.run("write");
  assert.equal(store.get().takeMerge?.error, "Shorten the instruction.");
});

for (const parked of [false, true]) {
  test("a confirmed retry on another line clears the " + (parked ? "parked" : "visible") + " draft", async () => {
    const initial = siblings("one");
    let attempts = 0;
    const { api, continueCalls } = fakeApi({
      continueStory: async (_id, _text, _gen, _target, _delta, signal) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve(null))),
      createNode: async () => {
        if (++attempts === 1) throw new Error("Cannot save.");
        return linearPayload(["second"], { storyId: "one" });
      },
      loadStory: async () => initial
    });
    const store = storeOpenOn(initial, "first");
    store.set((state) => ({ ...state, connection: connectedState(api) }));
    const { actions: { takeMerge, generation } } = createActionsForStore(store);
    takeMerge.open();
    takeMerge.change({ instruction: "Keep both departures." });
    const write = takeMerge.run("write");
    await waitFor(() => continueCalls.length === 1);
    continueCalls[0]!.onDelta("The ferry arrived.");
    generation.stop();
    await write;
    assert.equal(store.get().generation.kind, "unsaved");
    if (parked) {
      const { route, story } = storeOpenOn(siblings("two"), "first").get();
      store.set((state) => ({ ...state, route, story }));
      assert.equal(store.get().mergeDrafts.one?.instruction, "Keep both departures.");
    }
    await generation.retrySave();
    assert.equal(store.get().generation.kind, "idle");
    assert.equal(store.get().takeMerge, null);
    assert.equal(store.get().mergeDrafts.one, undefined);
    assert.equal(continueCalls.length, 1);
  });
}

test("a comparison can retry after a receipt advances the revision without changing the manuscript", async () => {
  const initial = { ...siblings("one"), aggregateVersion: { kind: "v6" as const, revision: "00000000000000000001" } };
  const latest = { ...initial, aggregateVersion: { kind: "v6" as const, revision: "00000000000000000002" } };
  const { api } = fakeApi({
    loadStory: async () => latest,
    methods: { compareTakes: async (_id: string, _pair: unknown, _signal: AbortSignal, version: { revision: string }) => {
      if (version.revision !== latest.aggregateVersion.revision) throw plainFailure("revision_conflict", "Changed");
      return { events: "New event", tone: "Light", facts: "None" };
    } }
  });
  const store = storeOpenOn(initial, "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge } } = createActionsForStore(store);
  takeMerge.open();
  await takeMerge.run("compare");
  await takeMerge.run("compare");
  assert.equal(store.get().takeMerge?.comparison?.events, "New event");
});

test("a manual direction can use the same words as a synthesis request", async () => {
  const instruction = "Synthesize a new take from A and B.";
  const initial = linearPayload(["first"], { nodeOverrides: { first: { instruction, human: true } } });
  const { api, continueCalls } = fakeApi({ continueStory: async () => ({ payload: initial }) });
  const store = storeOpenOn(initial, "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { part } } = createActionsForStore(store);
  part.run("retake", "first");
  await waitFor(() => continueCalls.length === 1);
  assert.equal(continueCalls[0]?.instruction, instruction);
});

test("returning after a source was deleted keeps the draft and removes obsolete comparison results", async () => {
  const { api } = fakeApi({ methods: {
    compareTakes: async () => ({ events: "Old event", tone: "Light", facts: "None" })
  } });
  const store = storeOpenOn(siblings("one"), "first");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions: { takeMerge } } = createActionsForStore(store);
  takeMerge.open();
  takeMerge.change({ instruction: "Keep both departures." });
  await takeMerge.run("compare");
  assert.equal(store.get().takeMerge?.comparison?.events, "Old event");
  const visit = (target: ReturnType<typeof linearPayload>) => {
    const { route, story } = storeOpenOn(target, "first").get();
    store.set((state) => ({ ...state, route, story }));
  };
  visit(siblings("two"));
  visit(linearPayload(["first"], { storyId: "one" }));
  assert.equal(store.get().takeMerge?.instruction, "Keep both departures.");
  assert.equal(store.get().takeMerge?.comparison, undefined);
  assert.match(store.get().takeMerge?.error ?? "", /changed/i);
});
