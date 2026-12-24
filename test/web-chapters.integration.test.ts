import assert from "node:assert/strict";
import test from "node:test";
import { storyApiFromWorkerTransport, type StoryWorkerTransport } from "../client/worker-story-api.js";
import type { StoryPayload } from "../shared/types.js";
import {
  STORY_ID,
  connectedState,
  createActionsForStore,
  deferred,
  fakeApi,
  linearPayload,
  lostAnswer,
  plainFailure,
  providerFailure,
  storeOpenOn,
  toasts,
  waitFor
} from "./web-story-fixtures.js";

/**
 * Chapter breaks, summaries, and tags over a fake `StoryApi` (#409 step 7a):
 * only what a browser test cannot reach — a lost answer, a rejected provider
 * call, a busy refusal, a summary that lands after Stop. Real app actions.
 */

const BREAK = { id: "br1", parentPartId: "b", title: "Second", createdAt: new Date(0).toISOString() };

const PLAIN = linearPayload(["a", "b", "c"]);
const WITH_BREAK = linearPayload(["a", "b", "c"], { chapterBreaks: [BREAK] });

function open(payload: StoryPayload, apiOptions: Parameters<typeof fakeApi>[0] = {}) {
  const store = storeOpenOn(payload, "b");
  const fake = fakeApi(apiOptions);
  store.set((state) => ({ ...state, connection: connectedState(fake.api) }));
  const { actions } = createActionsForStore(store);
  return { store, fake, actions };
}

function openPayload(store: ReturnType<typeof open>["store"]): StoryPayload {
  const story = store.get().story;
  assert.equal(story.kind, "loaded");
  return story.kind === "loaded" ? story.payload : PLAIN;
}

test("a break whose answer was lost is found by the reload: counted once, and u can take it back", async () => {
  const removed: string[] = [];
  const { actions, fake, store } = open(PLAIN, {
    loadStory: async () => WITH_BREAK,
    methods: {
      createChapterBreak: async () => { throw lostAnswer(); },
      removeChapterBreak: async (_storyId: string, breakId: string) => {
        removed.push(breakId);
        return { payload: PLAIN, removed: {} };
      }
    }
  });

  await actions.chapters.addBreak("b");
  assert.equal(fake.calls.filter((name) => name === "createChapterBreak").length, 1);
  assert.equal(openPayload(store).chapterBreaks.length, 1);
  assert.deepEqual(store.get().chapters.undo[STORY_ID], [{ kind: "added", breakId: "br1" }]);

  await actions.chapters.undo();
  assert.deepEqual(removed, ["br1"]);
  assert.equal(openPayload(store).chapterBreaks.length, 0);
  assert.deepEqual(store.get().chapters.undo[STORY_ID], []);
});

test("a removal whose answer was lost is found by the reload: no undo entry, and the toast says so", async () => {
  const { actions, store } = open(WITH_BREAK, {
    loadStory: async () => PLAIN,
    methods: { removeChapterBreak: async () => { throw lostAnswer(); } }
  });

  await actions.chapters.removeBreak("br1");
  assert.equal(openPayload(store).chapterBreaks.length, 0);
  assert.equal(store.get().chapters.undo[STORY_ID], undefined);
  assert.ok(toasts(store).includes("Removed. This one cannot be undone."));
});

test("a rejected summary reloads the story, and the next rename is built on the fresh version", async () => {
  const fresh = linearPayload(["a", "b", "c"], { chapterBreaks: [BREAK] });
  const order: string[] = [];
  const { actions, store } = open(WITH_BREAK, {
    loadStory: async () => { order.push("load"); return fresh; },
    methods: {
      summarizeChapter: async () => { order.push("summarize"); throw providerFailure("The model refused."); },
      renameChapterBreak: async () => { order.push("rename"); return fresh; }
    }
  });

  await actions.chapters.summarize(1);
  assert.deepEqual(order, ["summarize", "load"]);
  assert.equal(openPayload(store), fresh);
  assert.ok(toasts(store).includes("The model refused."));
  assert.equal(store.get().chapters.summaryRun, null);

  actions.chapters.startRename("br1", "manuscript");
  actions.chapters.setRenameText("Third");
  await actions.chapters.saveRename();
  assert.deepEqual(order, ["summarize", "load", "rename"]);
});

test("a busy refusal is retried for a summary and for a tag", async () => {
  let summaries = 0;
  let tags = 0;
  const { actions, store } = open(WITH_BREAK, {
    methods: {
      summarizeChapter: async () => {
        summaries += 1;
        if (summaries === 1) throw plainFailure("resource_busy", "busy");
        return WITH_BREAK;
      },
      putBookmark: async () => {
        tags += 1;
        if (tags === 1) throw plainFailure("resource_busy", "busy");
        return WITH_BREAK;
      }
    }
  });

  await actions.chapters.summarize(1);
  assert.equal(summaries, 2);
  assert.ok(toasts(store).includes("Chapter One summarized."));

  actions.tags.openForPart("c");
  actions.tags.setName("Ending");
  await actions.tags.save();
  assert.equal(tags, 2);
  assert.equal(store.get().tags.open, null);
});

test("a busy refusal after Stop is not retried", async () => {
  let summaries = 0;
  const first = deferred<StoryPayload>();
  const { actions, store } = open(WITH_BREAK, {
    loadStory: async () => WITH_BREAK,
    methods: {
      summarizeChapter: async () => {
        summaries += 1;
        return await first.promise;
      }
    }
  });

  const run = actions.chapters.summarize(1);
  await waitFor(() => summaries === 1);
  assert.equal(actions.chapters.stopSummary(), true);
  first.reject(plainFailure("resource_busy", "busy"));
  await run;
  assert.equal(summaries, 1);
  assert.ok(toasts(store).includes("Chapter One summary stopped."));
  assert.equal(store.get().chapters.summaryRun, null);
});

test("a busy line switch selects the saved summary without creating a second take", async () => {
  let attempts = 0;
  const { actions, store, fake } = open(PLAIN, {
    loadStory: async () => PLAIN,
    methods: {
      createSummaryTake: async () => ({ nodeId: "summary", narrowedTo: null }),
      switchLine: async (_storyId: string, nodeId: string) => {
        if (++attempts === 1) throw plainFailure("resource_busy", "busy");
        return linearPayload(["a", "b", "c", nodeId]);
      }
    }
  });

  await actions.chapters.summarizeLine();
  assert.equal(attempts, 2);
  assert.equal(fake.calls.filter((name) => name === "createSummaryTake").length, 1);
  assert.equal(openPayload(store).path.at(-1)?.id, "summary");
  assert.ok(toasts(store).includes("Summary take saved."));
});

test("a busy confirming read retries the read without generating another summary", async () => {
  const version = { kind: "v6" as const, revision: "00000000000000000001" };
  const next = { ...version, revision: "00000000000000000002" };
  const switched = linearPayload(["a", "b", "c", "summary"]);
  let creations = 0;
  let refused = false;
  const api = storyApiFromWorkerTransport({
    call: async (method: string) => {
      if (method === "createSummaryTake") {
        creations++;
        return { nodeId: "summary", narrowedTo: { nodeId: "b", offset: null } };
      }
      if (method === "loadStory") {
        if (creations === 0) return { ...PLAIN, aggregateVersion: version };
        if (!refused) {
          refused = true;
          throw plainFailure("resource_busy", "busy");
        }
        return { ...PLAIN, nodes: switched.nodes, aggregateVersion: next };
      }
      if (method === "switchLine") return switched;
      throw new Error(method);
    }
  } as StoryWorkerTransport);
  const store = storeOpenOn(await api.loadStory(STORY_ID), "b");
  store.set((state) => ({ ...state, connection: connectedState(api) }));
  const { actions } = createActionsForStore(store);

  await actions.chapters.summarizeLine();
  assert.equal(creations, 1);
  assert.equal(openPayload(store).path.at(-1)?.id, "summary");
  assert.ok(toasts(store).includes("Summary take saved. It covers less of the story than requested."));
});

test("a declined summary switch keeps the newer line and reports the inactive take", async () => {
  const changed = linearPayload(["a", "b", "other"]);
  const { actions, store } = open(PLAIN, {
    loadStory: async () => changed,
    methods: {
      createSummaryTake: async () => ({ nodeId: "summary", narrowedTo: { nodeId: "b", offset: null } }),
      switchLine: async () => changed
    }
  });
  await actions.chapters.summarizeLine();
  assert.equal(openPayload(store), changed);
  assert.ok(toasts(store).includes("Summary take saved. It covers less of the story than requested. Check the map for the take."));
});

for (const refusal of ["resource_busy", "revision_conflict"]) {
  test(`a saved summary keeps its coverage warning when line selection ends in ${refusal}`, async () => {
    const saved = { ...PLAIN, nodes: linearPayload(["a", "b", "c", "summary"]).nodes };
    const { actions, store, fake } = open(PLAIN, {
      loadStory: async () => saved,
      methods: {
        createSummaryTake: async () => ({ nodeId: "summary", narrowedTo: { nodeId: "b", offset: null } }),
        switchLine: async () => { throw plainFailure(refusal, "Cannot select this line."); }
      }
    });
    await actions.chapters.summarizeLine();
    assert.equal(fake.calls.filter((name) => name === "createSummaryTake").length, 1);
    assert.equal(openPayload(store), saved);
    assert.ok(toasts(store).includes("Summary take saved. It covers less of the story than requested. Check the map for the take."));
    assert.ok(toasts(store).some((message) => refusal === "revision_conflict"
      ? message.includes("reloaded") : message.includes("Cannot select this line.")));
  });
}

test("Stop with no summary receipt reloads the story without claiming a saved take was dropped", async () => {
  const pending = deferred<null>();
  const saved = { ...PLAIN, nodes: linearPayload(["a", "b", "c", "summary"]).nodes };
  const { actions, store, fake } = open(PLAIN, {
    loadStory: async () => saved,
    methods: { createSummaryTake: async () => pending.promise }
  });

  const run = actions.chapters.summarizeLine();
  await waitFor(() => fake.calls.includes("createSummaryTake"));
  assert.equal(actions.chapters.stopSummary(), true);
  pending.resolve(null);
  await run;
  assert.equal(openPayload(store), saved);
  assert.equal(fake.calls.includes("switchLine"), false);
  assert.ok(toasts(store).includes("Summary stopped. Check the map for a saved take."));
});

for (const narrowedTo of [null, { nodeId: "b", offset: null }]) {
  const coverage = narrowedTo === null ? "complete" : "shortened";
  test(`Stop cancels a busy line switch and reports the saved ${coverage} summary`, async () => {
    const first = deferred<StoryPayload>();
    const switched = linearPayload(["a", "b", "c", "summary"]);
    const saved = { ...PLAIN, nodes: switched.nodes };
    let attempts = 0;
    const { actions, store } = open(PLAIN, {
      loadStory: async () => saved,
      methods: {
        createSummaryTake: async () => ({ nodeId: "summary", narrowedTo }),
        switchLine: async () => ++attempts === 1 ? first.promise : switched
      }
    });

    const run = actions.chapters.summarizeLine();
    await waitFor(() => attempts === 1);
    first.reject(plainFailure("resource_busy", "busy"));
    assert.equal(actions.chapters.stopSummary(), true);
    await run;
    assert.equal(attempts, 1);
    assert.equal(openPayload(store), saved);
    const message = narrowedTo === null
      ? "Summary take saved before stop."
      : "Summary take saved before stop. It covers less of the story than requested.";
    assert.ok(toasts(store).includes(message));
    assert.equal(store.get().chapters.summaryRun, null);
  });
}

test("a summary that arrives after Stop is kept and says it completed before the stop", async () => {
  const done = deferred<StoryPayload>();
  const { actions, store } = open(WITH_BREAK, { methods: { summarizeChapter: () => done.promise } });

  const run = actions.chapters.summarize(1);
  await waitFor(() => store.get().chapters.summaryRun !== null);
  actions.chapters.stopSummary();
  assert.equal(store.get().chapters.summaryRun?.phase, "stopping");
  done.resolve(WITH_BREAK);
  await run;
  assert.ok(toasts(store).includes("Chapter One summary completed before stop."));
  assert.equal(store.get().chapters.summaryRun, null);
});
