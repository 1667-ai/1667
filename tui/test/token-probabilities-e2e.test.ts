import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { KeyEvent } from "@opentui/core";
import { createDurableMutationId } from "../../shared/durable-mutation-id.js";
import { ownedLoopbackHttpSupported } from "../../server/provider-fetch.js";
import { setTokenRoute, tokenProvider } from "../../test/token-continuation-fixture.js";
import { handleKey, initialState } from "../src/app.js";
import { requestGenerationStop } from "../src/generation-action.js";
import { runningFactConsistency } from "../src/fact-consistency-actions.js";
import type { AppSource } from "../src/app.js";
import { normalizeUserConfig } from "../src/config.js";
import { createStoryViewModel, rowIndexForNode } from "../src/model.js";
import { renderStoryScreen } from "../src/screens/story.js";
import { frameText } from "../src/screens/story/frame.js";
import { createWorkerStoryApi, type WorkerStoryApi } from "../src/worker-api.js";
import { createWrapCache, type ProseStyle } from "../src/wrap.js";

/**
 * Issue #291 phase 4's end-to-end test: drive a real dry-run generation
 * through the embedded worker backend — the same StoryApi the interactive
 * TUI talks to, with no HTTP or spawned process — with the profile's
 * `tokenProbabilities` field set, then open the viewer and read the
 * rendered table off the frame. This is what makes the claim "the viewer
 * shows what the provider actually returned" true rather than assumed: the
 * capture, the storage, and the read route (phases 2 and 3) all run for
 * real here, not through a demo fixture standing in for them.
 */

function key(name: string): KeyEvent {
  return { name, sequence: name, shift: false, ctrl: false, meta: false } as KeyEvent;
}

let cleanup: (() => Promise<void>) | null = null;

afterEach(async () => {
  await cleanup?.();
  cleanup = null;
});

async function embeddedBackend(): Promise<WorkerStoryApi> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "1667-token-probabilities-e2e-"));
  const previousData = process.env.AI_1667_DATA;
  process.env.AI_1667_DATA = dataDir;
  const backend = await createWorkerStoryApi();
  cleanup = async () => {
    await backend.dispose();
    if (previousData === undefined) delete process.env.AI_1667_DATA;
    else process.env.AI_1667_DATA = previousData;
    await rm(dataDir, { recursive: true, force: true });
  };
  return backend;
}

async function enableTokenProbabilities(
  api: WorkerStoryApi["api"],
  requested: number
): Promise<void> {
  const view = await api.getSettings();
  if (view.dataFormat !== 2 || !view.editable) throw new Error("expected an editable format-2 settings document");
  const profile = view.document.profiles.default;
  if (profile === undefined) throw new Error("expected a default generation profile");
  const mutationId = createDurableMutationId();
  await api.saveSettings({
    transportOperationId: `fixture:${mutationId}`,
    mutationId,
    expectedStateGeneration: view.stateGeneration,
    document: {
      ...view.document,
      profiles: {
        ...view.document.profiles,
        default: { ...profile, tokenProbabilities: requested }
      }
    }
  });
}

function appSource(api: WorkerStoryApi["api"], settingsView: Awaited<ReturnType<WorkerStoryApi["api"]["getSettings"]>>): AppSource {
  return {
    payload: {
      id: "", title: "", createdAt: "", updatedAt: "", path: [], nodes: [],
      tags: [], facts: [], chapterBreaks: [], recentNodeIds: [], activeRootId: null
    } as unknown as AppSource["payload"],
    api,
    demo: false,
    stories: [],
    settingsView,
    settings: settingsView.effective,
    storyFolder: "",
    exportDirectory: process.cwd(),
    connection: null,
    config: normalizeUserConfig({ updates: { mode: "notify" } }),
    readingPositions: {}
  };
}

test("Enter continues from the selected alternative and leaves the original take available", async () => {
  if (!ownedLoopbackHttpSupported()) return;
  let arrived!: () => void;
  const pending = new Promise<void>((resolve) => { arrived = resolve; });
  const provider = await tokenProvider(arrived);
  try {
    const { api } = await embeddedBackend();
    await setTokenRoute(api, provider.baseUrl);
    const { id } = await api.createStory("Two skies");
    const first = await api.continueStory(id, "Show the sky.", "sky", { parentId: null }, () => {}, new AbortController().signal);
    const source = appSource(api, await api.getSettings());
    source.payload = first!.payload;
    const original = source.payload.path[0]!;
    const state = initialState(source, false);
    state.focusIndex = rowIndexForNode(createStoryViewModel(source.payload), original.id);
    const cache = createWrapCache<ProseStyle>();
    const displayed: string[] = [];
    const press = (name: string) => handleKey(key(name), state, source, cache, () => {
      if (state.stream) displayed.push(createStoryViewModel(state.payload, state.stream).visiblePayload.path[0]?.text ?? "");
    },
      async () => requestGenerationStop(state, () => {}), () => {});
    await setTokenRoute(api, provider.baseUrl, "openai");
    await press("l");
    expect(frameText(renderStoryScreen(state, { width: 80, height: 24, wrapCache: cache }).lines)).toContain("OpenAI");
    await press("escape");
    await setTokenRoute(api, provider.baseUrl);
    await press("l");
    await press("right");
    await press("return");
    expect(state.mode).toBe("PROBS");
    await press("down");
    expect(frameText(renderStoryScreen(state, { width: 80, height: 24, wrapCache: cache }).lines)).toContain("new take");
    state.factConsistency = {
      input: { storyId: id, focusedPartId: original.id, scope: "chapter" },
      surface: runningFactConsistency({
        scope: "chapter", totalPartCount: 1, eligiblePartCount: 1, skippedPartCount: 0, checkedParts: []
      }),
      returnMode: "NAV"
    };
    await press("return");
    expect(frameText(renderStoryScreen(state, { width: 80, height: 24, wrapCache: cache }).lines)).toContain("Fact consistency check running");
    expect(provider.prompts).toHaveLength(1);
    state.factConsistency = null;
    const writing = press("return");
    await pending;
    await press("escape");
    await writing;
    expect(state.mode).toBe("PROBS");
    expect(state.probs?.tokenIndex).toBe(1);
    expect(state.probs?.altIndex).toBe(1);
    expect((await api.loadStory(id)).path[0]!.id).toBe(original.id);
    await press("return");
    expect(state.mode).toBe("NAV");
    expect(provider.prompts).toHaveLength(3);
    expect(provider.prompts[1]!.at(-1)).toEqual({ role: "assistant", content: "The sun" });
    expect(provider.prompts[2]!.at(-1)).toEqual({ role: "assistant", content: "The sun" });
    const sibling = (await api.loadStory(id)).path[0]!;
    expect(sibling.id).not.toBe(original.id);
    expect(sibling.parentId).toBeNull();
    expect(sibling.text).toBe("The sun set.");
    state.payload = await api.switchLine(id, original.id);
    expect(state.payload.path[0]!.text).toBe("The moon rose.");
    state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), original.id);
    await press("l");
    await press("down");
    await press("return");
    expect(displayed).toContain(" A set.");
    expect((await api.loadStory(id)).path[0]!.text).toBe(" A set.");
    await api.switchLine(id, original.id);
    state.payload = await api.editNode(id, original, { text: "The sky changed." });
    state.focusIndex = rowIndexForNode(createStoryViewModel(state.payload), original.id);
    await press("l");
    expect(frameText(renderStoryScreen(state, { width: 80, height: 24, wrapCache: cache }).lines)).toContain("no longer match");
    await press("down");
    await press("return");
    expect(provider.prompts).toHaveLength(4);
  } finally {
    provider.close();
  }
}, 30_000);

test("Stop leaves the viewer closed when the refreshed take has changed", async () => {
  if (!ownedLoopbackHttpSupported()) return;
  let arrived!: () => void;
  const pending = new Promise<void>((resolve) => { arrived = resolve; });
  const provider = await tokenProvider(arrived);
  try {
    const { api } = await embeddedBackend();
    await setTokenRoute(api, provider.baseUrl);
    const { id } = await api.createStory("Changed sky");
    const first = await api.continueStory(id, "", "sky", { parentId: null }, () => {}, new AbortController().signal);
    const original = first!.payload.path[0]!;
    const source = appSource({
      ...api, loadStory: async () => {
        const current = await api.loadStory(id);
        return api.editNode(id, current.path[0]!, { text: "The sky changed." });
      }
    }, await api.getSettings());
    source.payload = first!.payload;
    const state = initialState(source, false);
    state.focusIndex = rowIndexForNode(createStoryViewModel(source.payload), original.id);
    const cache = createWrapCache<ProseStyle>();
    const press = (name: string) => handleKey(key(name), state, source, cache, () => {},
      async () => requestGenerationStop(state, () => {}), () => {});
    await press("l");
    await press("down");
    const writing = press("return");
    await pending;
    await press("escape");
    await writing;
    expect(state.payload.path[0]!.text).toBe("The sky changed.");
    expect(state.mode).toBe("NAV");
    expect(state.probs).toBeNull();
  } finally {
    provider.close();
  }
}, 30_000);

test("the viewer marks a selected line break and blocks a fragment in an older record", async () => {
  const { api } = await embeddedBackend();
  await setTokenRoute(api, "http://127.0.0.1:8080/v1");
  const { id } = await api.createStory("Stored probabilities");
  const prefix = "A distant light.\n".repeat(12) + "Beacon";
  const payload = await api.createNode(id, { parentId: null, text: prefix + '\n#x café灯"".' });
  const source = appSource({
    ...api, getTokenProbabilities: async () => ({
      format: "1667-token-probabilities", schemaVersion: 1, requested: 2, textOffset: prefix.length,
      steps: [
        { token: "\n", logprob: -0.5, alternatives: [{ token: " ", logprob: -1 }] },
        { token: "#x", logprob: -0.5, alternatives: [{ token: "x", logprob: -0.5 }, { token: "y", logprob: -1 }] },
        { token: " café", logprob: -3, alternatives: [{ token: " coffee", logprob: -0.5 }, { token: "\\xe7\\xab", logprob: -1 }] },
        { token: "灯", logprob: -0.5, alternatives: [{ token: "<0xAF>", logprob: -0.5 }, { token: "Z", logprob: -1 }] },
        { token: "", logprob: -0.5, alternatives: [{ token: '"\n', logprob: -0.5 }] },
        { token: '"', logprob: -0.5, alternatives: [{ token: '"', logprob: -0.5 }, { token: "She", logprob: -1 }] },
        { token: "", logprob: -3, alternatives: [{ token: " end", logprob: -0.5 }] },
        { token: '"', logprob: -0.5, alternatives: [{ token: '"', logprob: -0.5 }, { token: "He", logprob: -1 }] },
        { token: ".", logprob: -0.5, alternatives: [{ token: "Chapter", logprob: -0.5 }, { token: "Part", logprob: -1 }] }
      ]
    })
  }, await api.getSettings());
  source.payload = { ...payload, nodes: payload.nodes.map((node) => ({ ...node, tokenProbabilities: true })) };
  const state = initialState(source, false);
  state.focusIndex = rowIndexForNode(createStoryViewModel(source.payload), payload.path[0]!.id);
  const cache = createWrapCache<ProseStyle>();
  const press = (name: string) => handleKey(key(name), state, source, cache, () => {}, async () => {}, () => {});
  const frame = () => frameText(renderStoryScreen(state, { width: 80, height: 24, wrapCache: cache }).lines);
  await press("l");
  expect(frame()).toContain("Beacon↵");
  await press("right");
  await press("down");
  expect(frame()).toContain("Cannot verify a complete sampled token");
  await press("return");
  expect(state.mode).toBe("PROBS");
  await press("right");
  expect(frame()).toContain("continue as new take");
  await press("down");
  expect(frame()).toContain("Select a complete token.");
  await press("right");
  await press("down");
  expect(frame()).toContain("Cannot verify a complete sampled token");
  // Both listed and unlisted samples can be held back by an empty step.
  for (const word of ["She", "He"]) {
    await press("right");
    await press("right");
    await press("down");
    expect(frame()).toContain(word);
    expect(frame()).toContain("Cannot verify a complete sampled token");
  }
  await press("right");
  await press("down");
  expect(frame()).toContain("Cannot verify a complete sampled token");
});

describe("token probability viewer: end-to-end dry-run generation", () => {
  test("opening the viewer on a fresh dry-run take shows the real captured table", async () => {
    const backend = await embeddedBackend();
    const api = backend.api;
    const requested = 12;
    await enableTokenProbabilities(api, requested);

    const created = await api.createStory("Token probability fixture");
    const result = await api.continueStory(
      created.id,
      "Continue the passage.",
      "gen-token-probabilities-e2e",
      { parentId: null },
      () => {},
      new AbortController().signal
    );
    expect(result).not.toBe(null);
    const payload = result!.payload;
    const leaf = payload.path.at(-1)!;
    expect(payload.nodes.find((node) => node.id === leaf.id)?.tokenProbabilities).toBe(true);

    const settingsView = await api.getSettings();
    const source = appSource(api, settingsView);
    source.payload = payload;
    const state = initialState(source, false);
    state.focusIndex = rowIndexForNode(createStoryViewModel(payload), leaf.id);
    const cache = createWrapCache<ProseStyle>();
    await handleKey(key("l"), state, source, cache, () => {}, async () => {}, () => {});

    expect(state.mode).toBe("PROBS");
    expect(state.probs?.loading).toBe(false);
    expect(state.probs?.record).not.toBe(null);
    expect(state.probs?.record?.requested).toBe(requested);
    // The dry-run capture keeps every step's own token as its first
    // alternative (server/token-probability-capture.ts), so the very first
    // alternative row is always the one this table marks sampled.
    const firstToken = state.probs!.record!.steps[0]!.token;

    const frame = frameText(renderStoryScreen(state, { width: 120, height: 36, wrapCache: cache }).lines);
    expect(frame).toContain("token probabilities");
    expect(frame).toContain(`logprobs · top ${requested}`);
    expect(frame).toContain("✓ sampled");
    expect(frame).toContain(firstToken.trim());
    expect(frame).toContain("←→");
    expect(frame).toContain("⇥");

    await handleKey(key("escape"), state, source, cache, () => {}, async () => {}, () => {});
    expect(state.mode).toBe("NAV");
    expect(state.probs).toBe(null);
  }, 30_000);

  test("a take generated before the setting was on shows the honest empty state, not a crash", async () => {
    const backend = await embeddedBackend();
    const api = backend.api;

    const created = await api.createStory("No token probabilities yet");
    const result = await api.continueStory(
      created.id,
      "Continue the passage.",
      "gen-token-probabilities-e2e-off",
      { parentId: null },
      () => {},
      new AbortController().signal
    );
    expect(result).not.toBe(null);
    const payload = result!.payload;
    const leaf = payload.path.at(-1)!;
    expect(payload.nodes.find((node) => node.id === leaf.id)?.tokenProbabilities).toBe(undefined);

    const settingsView = await api.getSettings();
    const source = appSource(api, settingsView);
    source.payload = payload;
    const state = initialState(source, false);
    state.focusIndex = rowIndexForNode(createStoryViewModel(payload), leaf.id);
    const cache = createWrapCache<ProseStyle>();
    await handleKey(key("l"), state, source, cache, () => {}, async () => {}, () => {});

    expect(state.mode).toBe("PROBS");
    expect(state.probs?.record).toBe(null);
    const frame = frameText(renderStoryScreen(state, { width: 120, height: 36, wrapCache: cache }).lines);
    expect(frame).toContain(
      "Press , for Settings. Set alt count (alternatives per token) to 1–20. Save, then generate again."
    );
  }, 30_000);
});
