import { expect, test } from "bun:test";
import { ApiFailureError, ApiHttpError } from "../src/api-error.js";
import { handleKey } from "../src/app.js";
import { requestGenerationStop } from "../src/generation-action.js";
import { deferred, key, settingsHarness } from "./settings-test-harness.js";
import { createDemoController, demoStoryApi } from "../src/demo.js";
import { createStoryViewModel, rowIndexForNode } from "../src/model.js";
import { frameText } from "../src/screens/story/frame.js";
import { renderStoryScreen } from "../src/screens/story.js";

test("A asks the advisors from the story, types in text fields, and leaves a for Aside", async () => {
  const { state, cache, press } = settingsHarness();
  const capitalA = key("a", { sequence: "A", shift: true });
  const screen = () => frameText(renderStoryScreen(state, { width: 110, height: 28, wrapCache: cache }).lines);
  await press(capitalA);
  expect(screen()).toContain("suggested directions");
  await press(capitalA);
  expect(screen()).toContain("[ ] ALet the next choice");
  await press(key("escape"));
  await press(key("i"));
  await press(capitalA);
  expect(state.composer.text).toBe("A");
  await press(key("escape"));
  await press(key("a"));
  expect(state.mode).toBe("ASIDE");
});

test("scrolling while advisors work keeps the answer on a focused summary take", async () => {
  const { state, source, press } = settingsHarness();
  const demo = createDemoController();
  state.payload = demo.addSummaryTake("The boat came back empty.");
  const leaf = state.payload.path.at(-1)!;
  state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), leaf.id);
  const started = deferred<string | null>();
  const release = deferred<void>();
  const api = demoStoryApi(demo);
  source.api.suggestDirections = async (...args) => {
    started.resolve(args[1]);
    await release.promise;
    return api.suggestDirections(...args);
  };
  const asking = press(key("a", { sequence: "A", shift: true }));
  expect(await started.promise).toBe(leaf.id);
  await press(key("up", { shift: true }));
  await press(key("m"));
  release.resolve();
  await asking;
  expect(state.mode).toBe("MAP");
  await press(key("escape"));
  expect(state.mode).toBe("EDITOR");
  expect(state.editor?.composer.text).toContain("earlier clue");
});

test("the palette opens editable directions and sends checked lines as sibling takes", async () => {
  const { source, state, cache, press } = settingsHarness();
  const parent = state.payload.path[0]!;
  state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), parent.id);
  const before = state.payload.nodes.length;
  const submitted: string[] = [];
  const original = source.api.continueStory;
  source.api.continueStory = async (...args) => {
    submitted.push(args[1]);
    return await original(...args);
  };
  await press(key("x"));
  expect(state.mode).toBe("ACTIONS");
  await press(key("p", { ctrl: true }));
  for (const char of "ask advisors") await press(key(char));
  await press(key("return"));
  const screen = () => frameText(renderStoryScreen(state, { width: 110, height: 28, wrapCache: cache }).lines);
  expect(screen()).toContain("Plot editor");
  expect(screen()).toContain("ctrl+o select line");
  await press(key("s", { ctrl: true }));
  expect(submitted).toHaveLength(0);
  await press(key("o", { ctrl: true }));
  await press(key("end"));
  await press(key("!"));
  await press(key("down"));
  await press(key("o", { ctrl: true }));
  await press(key("s", { ctrl: true }));
  expect(submitted).toHaveLength(2);
  expect(submitted[0]?.endsWith("!")).toBeTrue();
  expect(submitted[1]).toContain("earlier clue");
  expect(state.payload.nodes.length).toBe(before + 2);
  expect(state.payload.nodes.slice(-2).map((part) => part.parentId)).toEqual([parent.id, parent.id]);
});

test("a take saved on another line points to the map and leaves the active part unmarked", async () => {
  const { state, source, press } = settingsHarness();
  const active = state.payload.path.at(-1)!;
  const original = source.api.continueStory;
  source.api.continueStory = async (...args) => {
    const before = state.payload;
    const result = await original(...args);
    return result && { ...result, payload: { ...before, nodes: result.payload.nodes } };
  };
  await press(key("a", { sequence: "A", shift: true }));
  await press(key("o", { ctrl: true }));
  await press(key("s", { ctrl: true }));
  expect(state.freshLandedAt?.has(active.id) ?? false).toBeFalse();
  expect(state.toast).toContain("map");
});

test("the remaining directions keep the map notice after a sibling lands on another line", async () => {
  const { state, source, cache, press } = settingsHarness();
  const original = source.api.continueStory;
  const before = state.payload;
  source.api.loadStory = async () => before;
  source.api.continueStory = async (...args) => {
    const result = await original(...args);
    return result && { ...result, payload: { ...before, nodes: result.payload.nodes } };
  };
  await press(key("a", { sequence: "A", shift: true }));
  await press(key("o", { ctrl: true }));
  await press(key("down"));
  await press(key("o", { ctrl: true }));
  await press(key("s", { ctrl: true }));
  const screen = frameText(renderStoryScreen(state, { width: 110, height: 28, wrapCache: cache }).lines);
  expect(screen).toContain("[x] Bring back");
  expect(screen).toContain("map");
  expect(screen).toContain("Copy");
});

test("a split advisor line must be repaired before Continue", async () => {
  const { state, press } = settingsHarness();
  const before = state.payload.nodes.length;
  await press(key("a", { sequence: "A", shift: true }));
  await press(key("o", { ctrl: true }));
  await press(key("right"));
  await press(key("return"));
  await press(key("s", { ctrl: true }));
  expect(state.mode).toBe("EDITOR");
  expect(state.editor?.composer.text).toContain("[x] L\net the next choice");
  expect(state.payload.nodes).toHaveLength(before);
});

test("a refusal while the map is open keeps edited lines and retries only unfinished siblings", async () => {
  const { state, source, press } = settingsHarness();
  const parent = state.payload.path.at(-1)!;
  state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), parent.id);
  const submitted: string[] = [];
  const original = source.api.continueStory;
  const load = source.api.loadStory;
  const second = deferred<void>();
  const refuse = deferred<void>();
  let stale = false;
  source.api.loadStory = async (id) => {
    const refreshed = await load(id);
    stale = false;
    return refreshed;
  };
  source.api.continueStory = async (...args) => {
    submitted.push(args[1]);
    if (stale) throw new Error("The refusal advanced the story revision.");
    if (submitted.length === 2) {
      second.resolve();
      await refuse.promise;
      stale = true;
      throw new ApiFailureError({ kind: "plain", code: "provider_failure", status: 422, message: "Provider refused." });
    }
    return await original(...args);
  };
  await press(key("a", { sequence: "A", shift: true }));
  await press(key("o", { ctrl: true }));
  await press(key("down"));
  await press(key("o", { ctrl: true }));
  await press(key("end"));
  await press(key("!"));
  const writing = press(key("s", { ctrl: true }));
  await second.promise;
  await press(key("m"));
  refuse.resolve();
  await writing;
  expect(state.mode).toBe("MAP");
  await press(key("escape"));
  expect(state.mode).toBe("EDITOR");
  expect(state.editor?.composer.text).toContain("[ ] Let the next choice");
  expect(state.editor?.composer.text).toContain("[x] Bring back an earlier clue as a warning.!");
  await press(key("s", { ctrl: true }));
  expect(submitted).toHaveLength(3);
  expect(submitted[2]).toBe(submitted[1]);
  expect(state.payload.nodes.slice(-2).map((part) => part.parentId)).toEqual([parent.id, parent.id]);
});

test("an unknown HTTP outcome never preselects the committed direction again", async () => {
  const { state, source, press } = settingsHarness();
  const original = source.api.continueStory;
  const sent: string[] = [];
  source.api.continueStory = async (...args) => {
    sent.push(args[1]);
    const saved = await original(...args);
    if (sent.length === 1) {
      throw new ApiHttpError({ kind: "plain", code: "generation_outcome_unknown", status: 409, message: "Lost confirmation." });
    }
    return saved;
  };
  await press(key("a", { sequence: "A", shift: true }));
  await press(key("o", { ctrl: true }));
  await press(key("down"));
  await press(key("o", { ctrl: true }));
  await press(key("s", { ctrl: true }));
  expect(state.editor?.composer.text).toContain("[ ] Let the next choice");
  await press(key("s", { ctrl: true }));
  expect(sent).toHaveLength(2);
  expect(sent[1]).toContain("earlier clue");
  const [first, second] = state.payload.nodes.slice(-2);
  expect(first!.parentId).toBe(second!.parentId);
});

test("an unchanged story reloaded during review still accepts the edited direction", async () => {
  const { state, press } = settingsHarness();
  state.payload = { ...state.payload, aggregateVersion: { kind: "v6", revision: "00000000000000000001" } };
  await press(key("a", { sequence: "A", shift: true }));
  await press(key("o", { ctrl: true }));
  state.payload = structuredClone(state.payload);
  const count = state.payload.nodes.length;
  await press(key("s", { ctrl: true }));
  expect(state.payload.nodes.length).toBe(count + 1);
});

test("dismissing an unsaved partial returns to the unsent advisor edits", async () => {
  const { state, source, cache, press } = settingsHarness();
  source.api.continueStory = async (_id, _instruction, _genId, _target, onDelta) => {
    onDelta("The keeper left.");
    throw new ApiFailureError({
      kind: "plain", code: "provider_failure", status: 504, timeout: "provider-idle", message: "Timed out."
    });
  };
  source.api.createNode = async () => { throw new Error("Cannot save the partial."); };
  await press(key("a", { sequence: "A", shift: true }));
  await press(key("o", { ctrl: true }));
  await press(key("down"));
  await press(key("o", { ctrl: true }));
  await press(key("end"));
  await press(key("!"));
  await press(key("s", { ctrl: true }));
  expect(state.stream?.text).toBe("The keeper left.");
  await handleKey(key("escape"), state, source, cache, () => {}, async () => requestGenerationStop(state, () => {}), () => {});
  expect(state.editor?.composer.text).toContain("[x] Bring back an earlier clue as a warning.!");
});
