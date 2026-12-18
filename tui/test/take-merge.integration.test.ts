import { expect, test } from "bun:test";
import type { ContinueTarget } from "../../client/api.js";
import { createStoryViewModel, rowIndexForNode } from "../src/model.js";
import { renderStoryScreen } from "../src/screens/story.js";
import { frameText } from "../src/screens/story/frame.js";
import { deferred, key, settingsHarness } from "./settings-test-harness.js";
import { ApiFailureError } from "../src/api-error.js";
import { requestGenerationStop } from "../src/generation-action.js";
import { drainStreamPresentation } from "../src/stream-text.js";
import { dispatch } from "../src/app.js";
import { mouseToAction } from "../src/mouse-actions.js";

async function openMerge() {
  const harness = settingsHarness();
  const { state, source, cache, press } = harness;
  state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), "p12");
  const targets: ContinueTarget[] = [];
  const original = source.api.continueStory;
  source.api.continueStory = async (...args) => {
    targets.push(args[3]);
    return original(...args);
  };
  await press(key("p", { ctrl: true }));
  for (const char of "merge takes") await press(key(char));
  await press(key("return"));
  const screen = () => frameText(renderStoryScreen(state, { width: 100, height: 29, wrapCache: cache }).lines);
  expect(screen()).toContain("Take A");
  expect(screen()).toContain("Take B");
  expect(screen()).toContain("You tell the model what to keep");
  expect(screen()).toContain("The model chooses ideas from both takes");
  return { ...harness, targets, screen };
}

test("terminal compares siblings, clears the comparison on selection, and writes the instructed pair", async () => {
  const { state, press, targets, screen } = await openMerge();
  const before = state.payload.nodes.length;
  await press(key("c"));
  expect(screen()).toContain("Events");
  expect(screen()).toContain("Facts");
  expect(screen()).toContain("Tone");
  expect(targets).toHaveLength(0);
  await press(key("b"));
  expect(screen()).not.toContain("Sample comparison");
  await press(key("m"));
  await press(key("s", { ctrl: true }));
  expect(targets).toHaveLength(0);
  for (const char of "Keep A") await press(key(char, { sequence: char }));
  await press(key("s", { ctrl: true }));
  expect(targets).toEqual([{ parentId: "p11", merge: { mode: "merge", takeA: "p12", takeB: "p12-t2" } }]);
  expect(state.payload.path.at(-1)?.instruction).toBe("Keep A");
  expect(state.payload.nodes.length).toBe(before + 1);
  expect(state.payload.nodes.some((node) => node.id === "p12")).toBeTrue();
  await press(key("r"));
  expect(targets).toHaveLength(1);
  expect(state.toast).toContain("Merge takes");
}, 15000);

test("the map compares and merges siblings on another branch without switching lines before submission", async () => {
  const { state, source, press, cache } = settingsHarness();
  state.payload = await source.api.switchLine(state.payload.id, "p8-alt-1");
  state.payload = {
    ...state.payload,
    nodes: state.payload.nodes.map((node) => node.id === "p12-t2" ? { ...node, role: "summary" as const } : node)
  };
  const path = state.payload.path.map((part) => part.id);
  expect(path).not.toContain("p11");
  const pairs: unknown[] = [];
  const compare = source.api.compareTakes;
  source.api.compareTakes = async (...args) => {
    pairs.push(args[1]);
    return compare(...args);
  };
  await press(key("m"));
  await press(key("m"));
  state.map!.treeCursorId = "p12-t1";
  await press(key("p", { ctrl: true }));
  for (const char of "merge takes") await press(key(char));
  await press(key("return"));
  await press(key("c"));
  expect(pairs).toEqual([{ takeA: "p12-t1", takeB: "p12" }]);
  expect(state.payload.path.map((part) => part.id)).toEqual(path);
  const screen = frameText(renderStoryScreen(state, { width: 100, height: 29, wrapCache: cache }).lines);
  expect(screen).toContain("Take B   3 ·");
  await press(key("s"));
  await press(key("s", { ctrl: true }));
  expect(state.payload.path.at(-1)?.parentId).toBe("p11");
  expect(state.payload.path.at(-1)?.mergeInstruction).toBeTrue();
}, 15000);

test("a stopped merge on another branch keeps unsaved prose visible if the save fails", async () => {
  const { state, source, press, cache } = settingsHarness();
  state.payload = await source.api.switchLine(state.payload.id, "p8-alt-1");
  const started = deferred<void>();
  source.api.continueStory = async (_id, _text, _gen, _target, delta, signal) => {
    delta("She found the silver key.");
    started.resolve();
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve(null)));
  };
  source.api.createNode = async () => { throw new Error("Cannot save the partial take."); };
  await press(key("m"));
  await press(key("m"));
  state.map!.treeCursorId = "p12-t1";
  await press(key("p", { ctrl: true }));
  for (const char of "merge takes") await press(key(char));
  await press(key("return"));
  await press(key("s"));
  const writing = press(key("s", { ctrl: true }));
  await started.promise;
  const screen = () => frameText(renderStoryScreen(state, { width: 100, height: 29, wrapCache: cache }).lines);
  await drainStreamPresentation(state.stream!);
  const streaming = screen();
  requestGenerationStop(state, () => {});
  await writing;
  expect(streaming).toContain("She found the silver key.");
  expect(screen()).toContain("She found the silver key.");
  expect(state.toast).toContain("Cannot save the partial take.");
  expect(state.toast).toContain("Copy");
  expect(state.payload.path.at(-1)?.id).toBe("p8-alt-1");
});

test("a confirmed result on another line after Stop does not reopen the merge editor", async () => {
  const { state, source, press } = await openMerge();
  const started = deferred<void>();
  const payload = await source.api.switchLine(state.payload.id, "p8-alt-1");
  source.api.continueStory = async (_id, _text, _gen, _target, _delta, signal) => {
    started.resolve();
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve({ payload, droppedFacts: [] })));
  };
  await press(key("s"));
  const writing = press(key("s", { ctrl: true }));
  await started.promise;
  requestGenerationStop(state, () => {});
  await writing;
  expect(state.editor).toBeNull();
  expect(state.toast).toContain("another line");
});

test("a comparison conflict replaces obsolete choices and keeps the instruction", async () => {
  const { state, source, press, screen } = await openMerge();
  await press(key("m"));
  for (const char of "keep both") await press(key(char));
  await press(key("escape"));
  await source.api.deleteNode(state.payload.id, "p12-t1", 1);
  const original = source.api.compareTakes;
  source.api.compareTakes = async () => {
    throw new ApiFailureError({ kind: "plain", code: "revision_conflict", status: 409, message: "Story changed." });
  };
  await press(key("c"));
  source.api.compareTakes = original;
  await press(key("c"));
  expect(screen()).toContain("Sample comparison");
  await press(key("m"));
  expect(state.editor?.composer.text).toBe("keep both");
});

test("a lost terminal response after Stop prevents a second submission", async () => {
  const { state, source, press } = await openMerge();
  const started = deferred<void>();
  let requests = 0;
  source.api.continueStory = async (_id, _text, _gen, _target, _delta, signal) => {
    requests++;
    started.resolve();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("Lost response"))));
  };
  await press(key("s"));
  const writing = press(key("s", { ctrl: true }));
  await started.promise;
  requestGenerationStop(state, () => {});
  await writing;
  expect(state.toast).toContain("Check the map");
  await press(key("s", { ctrl: true }));
  expect(requests).toBe(1);
});

test("Stop before any prose returns to the merge instruction and retries the same pair", async () => {
  const { state, source, press, targets } = await openMerge();
  const original = source.api.continueStory;
  const started = deferred<void>();
  let first: ContinueTarget | undefined;
  source.api.continueStory = async (_id, _text, _gen, target, _delta, signal) => {
    first = target;
    started.resolve();
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve(null)));
  };
  await press(key("b"));
  await press(key("m"));
  for (const char of "keep both") await press(key(char));
  const writing = press(key("s", { ctrl: true }));
  await started.promise;
  requestGenerationStop(state, () => {});
  await writing;
  expect(state.editor?.composer.text).toBe("keep both");
  expect(state.retakePrompt).toBeNull();
  source.api.continueStory = original;
  await press(key("s", { ctrl: true }));
  expect(targets).toEqual([first!]);
}, 15000);

test("lost merge confirmation keeps the instruction without sending a second request", async () => {
  const { state, source, press } = await openMerge();
  let requests = 0;
  source.api.continueStory = async () => {
    requests++;
    throw new Error("Lost confirmation.");
  };
  await press(key("m"));
  for (const char of "keep both") await press(key(char));
  await press(key("s", { ctrl: true }));
  expect(state.editor?.composer.text).toBe("keep both");
  await press(key("s", { ctrl: true }));
  expect(requests).toBe(1);
});

test("the wheel can reach the last line of a long comparison", async () => {
  const { state, source, cache, press, screen } = await openMerge();
  source.api.compareTakes = async () => ({ events: "An event.\n".repeat(34), tone: "Light", facts: "Only B has a ship." });
  await press(key("c"));
  expect(screen()).not.toContain("Only B has a ship.");
  const wheel = mouseToAction({
    type: "scroll", x: 12, y: 10, button: 0, modifiers: { shift: false, alt: false, ctrl: false },
    scroll: { direction: "down", delta: 1 }
  }, state);
  for (let i = 0; i < 36; i++) {
    await dispatch(wheel!, state, source, cache, () => {}, async () => {}, () => {});
  }
  expect(screen()).toContain("Only B has a ship.");
});

test("a completed comparison stays behind the command palette until it closes", async () => {
  const { state, source, press, screen } = await openMerge();
  const started = deferred<void>();
  const pending = deferred<void>();
  source.api.compareTakes = async () => {
    started.resolve();
    await pending.promise;
    return { events: "B sails away.", tone: "Light", facts: "None" };
  };
  const comparing = press(key("c"));
  await started.promise;
  await press(key("p", { ctrl: true }));
  expect(state.mode).toBe("COMMANDS");
  pending.resolve();
  await comparing;
  expect(state.mode).toBe("COMMANDS");
  await press(key("escape"));
  expect(screen()).toContain("B sails away.");
});

test("an empty Stop after a concurrent edit keeps the instruction for copying", async () => {
  const { state, source, press } = await openMerge();
  const started = deferred<void>();
  source.api.continueStory = async (_id, _text, _gen, _target, _delta, signal) => {
    started.resolve();
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve(null)));
  };
  await press(key("m"));
  for (const char of "keep both") await press(key(char));
  const writing = press(key("s", { ctrl: true }));
  await started.promise;
  await source.api.editNode(state.payload.id, state.payload.path.at(-1)!, { text: "Another ending." });
  requestGenerationStop(state, () => {});
  await writing;
  expect(state.editor?.composer.text).toBe("keep both");
  expect(state.toast).toContain("changed");
});

test("terminal shows the strong model advice before synthesis and permits cancel without writing", async () => {
  const { press, targets, screen } = await openMerge();
  await press(key("s"));
  expect(screen()).toContain("strong model");
  expect(targets).toHaveLength(0);
  await press(key("escape"));
  await press(key("a"));
  await press(key("s"));
  await press(key("s", { ctrl: true }));
  expect(targets).toEqual([{ parentId: "p11", merge: { mode: "synthesize", takeA: "p12-t4", takeB: "p12-t1" } }]);
}, 15000);

test("the terminal keeps a refused instruction while the writer looks at the map", async () => {
  const { state, source, press, targets } = await openMerge();
  const original = source.api.continueStory;
  const start = deferred<void>();
  const refuse = deferred<void>();
  source.api.continueStory = async () => {
    start.resolve();
    await refuse.promise;
    throw new ApiFailureError({ kind: "plain", code: "provider_failure", status: 422, message: "Provider refused." });
  };
  await press(key("m"));
  for (const char of "keep both") await press(key(char));
  const writing = press(key("s", { ctrl: true }));
  await start.promise;
  await press(key("m"));
  refuse.resolve();
  await writing;
  expect(state.mode).toBe("MAP");
  state.map!.pathCursorId = "p12";
  state.map!.treeCursorId = "p12";
  await press(key("p", { ctrl: true }));
  for (const char of "merge takes") await press(key(char));
  await press(key("return"));
  expect(state.mode).toBe("MAP");
  expect(state.toast).toContain("draft");
  await press(key("escape"));
  expect(state.editor?.composer.text).toBe("keep both");
  source.api.continueStory = original;
  await press(key("s", { ctrl: true }));
  expect(targets[0]?.merge).toEqual({ mode: "merge", takeA: "p12", takeB: "p12-t1" });
}, 15000);
