import { expect, test } from "bun:test";
import type { SaveSettingsCommand } from "../../shared/settings-v2-types.js";
import { createConnectionMonitor } from "../src/connection.js";
import { createStoryViewModel, rowIndexForNode } from "../src/model.js";
import { mouseToAction } from "../src/mouse-actions.js";
import { renderStoryScreen } from "../src/screens/story.js";
import { frameText } from "../src/screens/story/frame.js";
import { draftRow, installSave, key, openSettings, selectRow, settingsHarness } from "./settings-test-harness.js";

test("the terminal requires an endpoint and switches analysis off after a URL change", async () => {
  const { state, source, press } = settingsHarness();
  const saved: SaveSettingsCommand[] = [];
  installSave(source, saved);
  await openSettings(press);
  await selectRow(press, state, "concept-enabled");
  await press(key("right"));
  expect(state.settings?.draft.document?.concepts).toBeUndefined();
  const url = "http://127.0.0.1:8767/v1/concepts/";
  await draftRow(press, state, "concept-url", url);
  await selectRow(press, state, "concept-enabled");
  await press(key("right"));
  await press(key("s"));
  expect(saved[0]?.document.concepts).toEqual({ url, enabled: true });
  if (state.mode !== "SETTINGS") await openSettings(press);
  await draftRow(press, state, "concept-url", "https://example.org/concepts");
  expect(state.settings?.draft.document?.concepts?.enabled).toBeFalse();
});

test("replacing the concept list stops the active analysis", async () => {
  const { source, press } = settingsHarness();
  const requests: AbortSignal[] = [];
  source.api.storyConcepts = async (_, scope, _part, signal) => {
    if (scope === "saved") return { enabled: true, passages: [] };
    requests.push(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const monitor = createConnectionMonitor(source.api);
  source.api = monitor.api;
  const failures: string[] = [];
  monitor.subscribe(state => { if (state.down) failures.push(state.error ?? "Disconnected"); });
  async function palette(destination: string) {
    await press(key("p", { ctrl: true }));
    for (const char of destination) await press(key(char));
    await press(key("return"));
  }
  await palette("concept tags");
  await press(key("return"));
  expect(requests[0]?.aborted).toBeFalse();
  await palette("concept tags");
  expect(requests[0]?.aborted).toBeTrue();
  await press(key("return"));
  expect(requests[1]?.aborted).toBeFalse();
  await palette("next request");
  expect(requests[1]?.aborted).toBeFalse();
  await palette("settings");
  expect(requests[1]?.aborted).toBeTrue();
  monitor.dispose();
  expect(failures).toEqual([]);
});

test("the request viewer keeps a Settings draft when the writer asks for concept tags", async () => {
  const { state, press } = settingsHarness();
  await openSettings(press);
  const url = "https://example.org/concepts";
  await draftRow(press, state, "concept-url", url);
  for (const command of ["next request", "concept tags"]) {
    await press(key("p", { ctrl: true }));
    for (const char of command) await press(key(char));
    await press(key("return"));
  }
  expect(state.mode).toBe("REQUEST");
  const notice = () => frameText(renderStoryScreen(state, { width: 96, height: 24 }).lines);
  expect(notice()).toContain("save or cancel Settings changes first");
  await press(key("escape"));
  expect(state.mode).toBe("SETTINGS");
  expect(state.settings?.draft.document?.concepts?.url).toBe(url);
  await selectRow(press, state, "default-author-brief");
  await press(key("return"));
  await press(key("z"));
  for (const command of ["next request", "concept tags"]) {
    await press(key("p", { ctrl: true }));
    for (const char of command) await press(key(char));
    await press(key("return"));
  }
  expect(state.mode).toBe("REQUEST");
  expect(notice()).toContain("close the current editor");
  await press(key("escape"));
  expect(state.mode).toBe("EDITOR");
  expect(state.editor?.composer.text).toContain("z");
});

test("the first click on an unselected part cannot run all takes from a suspended menu", async () => {
  const { state, source, press } = settingsHarness();
  source.api.storyConcepts = async () => ({ enabled: true, passages: [] });
  await openSettings(press);
  for (const command of ["next request", "concept tags"]) {
    await press(key("p", { ctrl: true }));
    for (const char of command) await press(key(char));
    await press(key("return"));
  }
  await press(key("down"));
  await press(key("down"));
  const frame = renderStoryScreen(state, { width: 96, height: 24 });
  state.hitRows = frame.derived.hitRows;
  const y = frame.lines.findIndex(line => frameText([line]).includes("Analyze part"));
  const action = mouseToAction({ type: "down", button: 0, x: 4, y,
    modifiers: { shift: false, alt: false, ctrl: false } }, state);
  expect(action).toMatchObject({ action: "focus-index", index: 0 });
});

test("the terminal lists concepts on request, filters tags and lands on the chosen part", async () => {
  const { state, source, cache, press } = settingsHarness();
  state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), "p12");
  const calls: string[] = [];
  source.api.storyConcepts = async (_, scope) => {
    calls.push(scope);
    return { enabled: true, passages: scope === "saved" ? [] : [
      { partId: "p11", excerpt: "The chapel rang.", labels: ["Bells", "Religion"] }
    ] };
  };
  const screen = () => frameText(renderStoryScreen(state, { width: 96, height: 24, wrapCache: cache }).lines);
  await press(key("p", { ctrl: true }));
  for (const char of "concept tags") await press(key(char));
  await press(key("return"));
  expect(calls).toEqual(["saved"]);
  expect(screen()).toContain("Analyze part 12");
  await press(key("down"));
  await press(key("return"));
  expect(calls).toEqual(["saved", "line"]);
  expect(screen()).toContain("Religion");
  await press(key("b"));
  expect(screen()).not.toContain("Religion");
  await press(key("return"));
  expect(screen()).toContain("The chapel rang.");
  await press(key("down"));
  await press(key("return"));
  expect(state.mode).toBe("NAV");
  expect(state.focusIndex).toBe(rowIndexForNode(createStoryViewModel(state.payload), "p11"));
  expect(screen()).not.toContain("The chapel rang.");
});
