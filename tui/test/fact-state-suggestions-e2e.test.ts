import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliRenderer, KeyEvent } from "@opentui/core";
import { storyApiFromWorkerTransport } from "../../client/worker-story-api.js";
import { factProposalPreference } from "../../host/fact-proposal-preference.js";
import { createWorkerHost } from "../../host/worker-host.js";
import { startHttpListener } from "../../server/http-listener.js";
import { ActionRuntime } from "../src/action-runtime.js";
import { createApi, textHash } from "../src/api.js";
import { handleKey, initialState, renderOnce, requestQuitForState } from "../src/app.js";
import { createConnectionMonitor } from "../src/connection.js";
import { demoAppSource } from "../src/demo.js";
import { attachHttpServer } from "../src/http-attach.js";
import { captureMouseActionState, mouseToAction } from "../src/mouse-actions.js";
import { reconcilePresentedMouseAction, type FrozenMouseEvent } from "../src/presented-mouse-action.js";
import { startRecoveryOrchestration } from "../src/recovery-orchestration.js";
import { requestRewriteStop } from "../src/rewrite-action.js";
import { renderStoryScreen } from "../src/screens/story.js";
import { frameText } from "../src/screens/story/frame.js";
import { currentPartActions, openActions, requestGenerationStop } from "../src/story-actions.js";
import { createWorkerStoryApi } from "../src/worker-api.js";
import { createWrapCache, type ProseStyle } from "../src/wrap.js";

async function withTerminal(run: (terminal: Awaited<ReturnType<typeof terminalSession>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "1667-suggestions-"));
  await mkdir(join(root, "machine"), { mode: 0o700 });
  const worker = await createWorkerStoryApi({
    dataDir: join(root, "data"), machineDir: join(root, "machine"), printLogs: true
  });
  try {
    const terminal = await terminalSession(worker.api, root);
    try {
      await run(terminal);
    } finally {
      terminal.backend.dispose();
    }
  } finally {
    await worker.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

async function terminalSession(api: Awaited<ReturnType<typeof createWorkerStoryApi>>["api"], root: string) {
  const preference = factProposalPreference(root, join(root, "machine"));
  const { id } = await api.createStory("Bridge");
  const payload = await api.createFact(id, { name: "Gate", text: "The gate is shut." });
  const source = { ...demoAppSource(), api, payload, demo: false, factProposalPreference: preference };
  const state = initialState(source, false);
  const cache = createWrapCache<ProseStyle>();
  const backend = new ActionRuntime(state, () => undefined);
  const dispatch = async (name: string, ctrl = false, shift = false, size?: { width: number; height: number }) => {
    const key = { name, sequence: ctrl ? String.fromCharCode(name.charCodeAt(0) - 96) : name, ctrl, shift, meta: false } as KeyEvent;
    await handleKey(key, state, source, cache, () => undefined, async () => undefined,
      () => undefined, size ? size as CliRenderer : null, undefined, undefined, backend);
  };
  const press = async (...args: Parameters<typeof dispatch>) => {
    await dispatch(...args);
    await backend.settle();
  };
  const panel = (width = 96, height = 24) => frameText(renderStoryScreen(state, { width, height, wrapCache: cache }).lines);
  const rewrite = async (sibling: boolean) => {
    const take = state.payload.path.at(-1)!;
    openActions(state, state.focusIndex, take.text.slice(0, 8), [
      { key: take.id + ":text", text: take.text, start: 0, end: 8 }
    ]);
    state.actions!.cursor = currentPartActions(state).findIndex(({ id }) => id === "rewrite-selection");
    await press("return");
    if (sibling) await press("s", true);
    else await press("return");
  };
  return { api, root, id, preference, state, source, backend, cache, dispatch, press, panel, rewrite };
}

test("review generated Fact State suggestions through the terminal, then reload the saved branch", () =>
  withTerminal(async ({ api, root, id, preference, state, press, panel, rewrite }) => {
    const other = await api.createStory("Different story");
    const review = async () => {
      await press("p", true);
      for (const character of "fact state suggestions") await press(character);
      await press("return");
    };
    let requests = 0;
    let exits = 0;
    let quitNotice: string | null = null;
    const suggest = api.suggestFactStates!;
    api.suggestFactStates = async (input) => {
      requests++;
      if (requests === 1) {
        requestQuitForState(state, () => undefined, () => { exits++; });
        quitNotice = state.toast;
      }
      return await suggest(input);
    };

    await press("space");
    expect(state.payload.path).toHaveLength(1);
    expect(requests).toBe(0);
    await press("s", false, true);
    await press("s", false, true);
    expect(await preference(id)).toBeFalse();
    expect(panel()).toContain("suggestions off");
    expect(panel(36)).toContain("Suggestions off");
    expect(panel(20)).toContain("s off");
    await press("s");
    expect(panel()).toContain("suggestions on");
    expect(panel(36)).toContain("Suggestions on");
    expect(panel(20)).toContain("s on");
    expect(await factProposalPreference(root, join(root, "machine"))(id)).toBeTrue();
    expect(await preference(other.id)).toBeFalse();
    await press("escape");

    await press("r");
    expect(requests).toBe(1);
    expect(exits).toBe(0);
    expect(quitNotice).toContain("Ctrl+C again");
    await press("p", true);
    await press("return");
    expect(panel()).toContain("Gate");
    expect(panel()).toContain("The gate is shut.");
    expect(panel()).toContain("Dry-run Fact State.");
    expect(panel()).toContain(state.payload.path[0]!.text.trim().slice(0, 12));
    await press("escape");
    expect((await api.loadStory(id)).facts[0]!.states).toHaveLength(1);
    expect(panel(80).split("\n").at(-1)).toContain("1 suggestion");
    expect(panel(150).split("\n")[1]).toContain("1 suggestion");
    await press("s", false, true);
    expect(panel()).toContain("Dry-run Fact State.");
    await press("r");
    expect(panel()).not.toContain("Dry-run Fact State.");
    expect((await api.loadStory(id)).facts[0]!.states).toHaveLength(1);
    await press("escape");
    expect(panel(80)).not.toContain("1 suggestion");
    expect(panel(150)).not.toContain("1 suggestion");
    await press("r");
    expect(requests).toBe(2);
    await press("r");
    expect(requests).toBe(3);
    const take = state.payload.path.at(-1)!;
    expect(panel(150).split("\n")[1]).toContain("2 suggestions");
    await review();
    expect(panel()).toContain("out of date");
    await press("a");
    expect((await api.loadStory(id)).facts[0]!.states).toHaveLength(1);
    await press("down");
    expect(panel()).toContain("2/2");
    await press("a");
    const saved = await api.loadStory(id);
    expect(saved.facts[0]!.states).toHaveLength(2);
    expect(saved.facts[0]!.states[1]).toMatchObject({ text: "Dry-run Fact State.", anchorPartId: take.id });
    expect(panel()).toContain("1/1");
    await press("escape");
    expect(panel(80).split("\n").at(-1)).toContain("1 suggestion");
    await press("s", false, true);
    await press("r");
    await press("escape");

    // Replacing text on the generated part does not trigger a utility request.
    await rewrite(false);
    expect(state.payload.path.at(-1)?.id).toBe(take.id);
    expect(state.payload.path.at(-1)?.updatedAt).toBeDefined();
    expect(requests).toBe(3);

    // A rewrite saved as a sibling is a new take with its own Anchor.
    await rewrite(true);
    const rewritten = state.payload.path.at(-1)!;
    expect(rewritten.id).not.toBe(take.id);
    expect(requests).toBe(4);
    await review();
    expect(panel()).toContain("The gate is shut.");
    await press("a");
    expect((await api.loadStory(id)).facts[0]!.states.at(-1)?.anchorPartId).toBe(rewritten.id);
    await press("escape");
    await rewrite(false);
    expect(state.payload.path.at(-1)?.id).toBe(rewritten.id);
    expect(requests).toBe(4);
    await rejects(suggest({
      storyId: id, partId: rewritten.id, genId: null, expectedTextHash: await textHash(rewritten.text),
      expectedAggregateVersion: state.payload.aggregateVersion!
    }), /no longer/);
    await review();
    await press("s");
    expect(panel()).toContain("suggestions off");
    await press("escape");
    await press("r");
    expect(state.payload.path.at(-1)!.id).not.toBe(rewritten.id);
    expect(requests).toBe(4);
  }), 30_000);

test("render-once writes the take without starting a paid review that cannot be kept", () =>
  withTerminal(async ({ api, source, id }) => {
    let requests = 0;
    source.factProposalPreference = async () => true;
    api.suggestFactStates = async () => { requests++; return []; };
    await renderOnce(source, 96, 24, " r");
    expect((await api.loadStory(id)).path).toHaveLength(1);
    expect(requests).toBe(0);
  }), 30_000);

test("a generation without a story version keeps the prose and skips the utility request", () =>
  withTerminal(async ({ api, state, id, preference, press }) => {
    await preference(id, true);
    const generate = api.continueStory;
    api.continueStory = async (...args) => {
      const result = await generate(...args);
      if (!result) return null;
      const { aggregateVersion: _version, ...payload } = result.payload;
      return { ...result, payload };
    };
    let requests = 0;
    api.suggestFactStates = async () => { requests++; return []; };
    await press("space");
    expect(state.payload.path.at(-1)!.text).toBe((await api.loadStory(id)).path.at(-1)!.text);
    expect(requests).toBe(0);
  }), 30_000);

test("a replay without a story version cannot authorize a suggestion", () =>
  withTerminal(async ({ api, state, id, preference, press, panel }) => {
    await preference(id, true);
    await press("space");
    const { aggregateVersion, ...replayed } = state.payload;
    expect(aggregateVersion).toBeDefined();
    state.payload = replayed;
    await api.listStories();
    await press("s", false, true);
    await press("a");
    expect((await api.loadStory(id)).facts[0]!.states).toHaveLength(1);
    expect(panel()).toContain("out of date");
    expect(panel()).not.toContain("a accept");
  }), 30_000);

test("the empty review can be paged on a small terminal", () =>
  withTerminal(async ({ press, panel }) => {
    const size = { width: 20, height: 10 };
    await press("s", false, true);
    const first = panel(size.width, size.height);
    expect(first).toContain("s off 1/");
    await press("pagedown", false, false, size);
    expect(panel(size.width, size.height)).toContain("s off 2/");
    await press("pageup", false, false, size);
    expect(panel(size.width, size.height)).toBe(first);
  }), 30_000);

test("the log keeps a suggestion failure when the writer changes stories", () =>
  withTerminal(async ({ api, state, id, preference, press, panel }) => {
    const other = await api.createStory("Road");
    await preference(id, true);
    api.suggestFactStates = async () => {
      state.payload = await api.loadStory(other.id);
      throw new Error("Utility model offline");
    };
    await press("space");
    expect(state.payload.id).toBe(other.id);
    expect(panel()).not.toContain("Utility model offline");
    await press("!");
    expect(panel()).toContain("Bridge");
    expect(panel()).toContain("Utility model offline");
  }), 30_000);

test("advisor directions review only the selected sibling after the batch", () =>
  withTerminal(async ({ api, state, id, preference, press, panel }) => {
    await preference(id, true);
    const requests: string[] = [];
    const suggest = api.suggestFactStates!;
    api.suggestFactStates = async (input) => {
      requests.push(input.partId);
      return await suggest(input);
    };
    await press("a", false, true);
    expect(panel()).toContain("Plot editor");
    await press("o", true);
    await press("down");
    await press("o", true);
    await press("s", true);
    expect(state.payload.nodes).toHaveLength(2);
    expect(requests).toEqual([state.payload.path.at(-1)!.id]);
    expect(panel()).toContain("1 suggestion");
  }), 30_000);

test("the open review distinguishes an unavailable utility model from a successful empty result", () =>
  withTerminal(async ({ api, id, preference, press, dispatch, panel }) => {
    await preference(id, true);
    api.suggestFactStates = async () => {
      await dispatch("s", false, true);
      throw new Error("Utility model offline");
    };
    await press("space");
    expect(panel()).toContain("Utility model offline");
    expect(panel()).not.toContain("No suggestions to review");
    await press("escape");
    api.suggestFactStates = async () => [];
    await press("space");
    await press("s", false, true);
    expect(panel()).toContain("No suggestions to review");
    expect(panel()).not.toContain("Utility model offline");
  }), 30_000);

for (const stage of ["request", "save"]) for (const outcome of ["success", "failure"]) {
  test(`a suggestion ${stage} ${outcome} leaves the active deletion confirmation visible`, () =>
    withTerminal(async ({ api, state, id, preference, press, dispatch }) => {
      await preference(id, true);
      const interrupt = async () => {
        if (stage === "save") await dispatch("escape");
        await dispatch("f");
        await dispatch("x");
        if (outcome === "failure") throw new Error("Connection failed");
      };
      if (stage === "save") {
        await press("space");
        await press("s", false, true);
        const save = api.createFactState!;
        api.createFactState = async (...args) => { await interrupt(); return save(...args); };
        await press("a");
      } else {
        const suggest = api.suggestFactStates!;
        api.suggestFactStates = async (input) => { await interrupt(); return suggest(input); };
        await press("space");
      }
      expect(state.mode).toBe("FACTS");
      expect(state.toast).toContain("delete this fact?");
      expect(state.payload.facts[0]!.states).toHaveLength(stage === "save" && outcome === "success" ? 2 : 1);
      await press("escape");
      expect((await api.loadStory(id)).facts).toHaveLength(1);
    }), 30_000);
}

test("a rename before the Rewrite reload cannot send the new Fact to the utility model", () =>
  withTerminal(async ({ api, state, id, preference, press, rewrite }) => {
    await press("space");
    await preference(id, true);
    let requests = 0;
    api.suggestFactStates = async () => { requests++; return []; };
    const replace = api.rewriteNode;
    api.rewriteNode = async (...args) => {
      const result = await replace(...args);
      const sibling = await api.loadStory(id);
      await api.patchFact(id, sibling.facts[0]!.id, { name: "Portcullis" });
      return result;
    };
    await rewrite(true);
    expect(state.payload.facts[0]!.name).toBe("Portcullis");
    expect(requests).toBe(0);
  }), 30_000);

test("a later append to a new Rewrite take does not start a review for the append", () =>
  withTerminal(async ({ api, state, id, preference, press, rewrite }) => {
    await press("space");
    await preference(id, true);
    let requests = 0;
    api.suggestFactStates = async () => { requests++; return []; };
    const replace = api.rewriteNode;
    api.rewriteNode = async (...args) => {
      const result = await replace(...args);
      const sibling = (await api.loadStory(id)).path.at(-1)!;
      await api.continueStory(id, "", "later-append", {
        appendTo: sibling.id, expectedTextHash: await textHash(sibling.text)
      }, () => {}, new AbortController().signal);
      return result;
    };
    await rewrite(true);
    expect(state.payload.path.at(-1)?.genId).toBe("later-append");
    expect(requests).toBe(0);
  }), 30_000);

test("a click captured before a selection change cannot save or discard the next suggestion", () =>
  withTerminal(async ({ state, id, preference, press, cache }) => {
    await preference(id, true);
    for (const direction of ["x", "y"]) {
      await press("i");
      await press(direction);
      await press("return");
    }
    await press("s", false, true);
    const display = (version: number) => {
      const frame = renderStoryScreen(state, { width: 80, height: 24, wrapCache: cache });
      state.hitRows = frame.derived.hitRows;
      const interaction = { version, frameToken: version, interactive: true, storyId: id, state: captureMouseActionState(state) };
      return { interaction, lines: frameText(frame.lines).split("\n") };
    };
    const first = display(1);
    expect(first.lines.join("\n")).toContain("1/2");
    await press("down");
    const second = display(2);
    expect(second.lines.join("\n")).toContain("2/2");
    for (const label of ["a accept", "r reject"]) {
      const y = first.lines.findIndex((line) => line.includes(label));
      const x = first.lines[y]!.indexOf(label);
      const event: FrozenMouseEvent = { type: "down", button: 0, x, y, modifiers: { shift: false, alt: false, ctrl: false } };
      const action = mouseToAction(event, first.interaction.state)!;
      expect(action.action).toBe(label.startsWith("a") ? "accept-suggestion" : "reject-suggestion");
      expect(mouseToAction(event, second.interaction.state)?.action).toBe(action.action);
      expect(reconcilePresentedMouseAction({
        action, event, captured: first.interaction, presented: second.interaction, state
      })).toBeNull();
    }
  }), 30_000);

test("a stop after commit keeps the model take without starting a utility request", () =>
  withTerminal(async ({ api, state, id, preference, press, rewrite }) => {
    await preference(id, true);
    let requests = 0;
    api.suggestFactStates = async () => { requests++; return []; };
    const generate = api.continueStory;
    api.continueStory = async (...args) => {
      const result = await generate(...args);
      requestGenerationStop(state, () => undefined);
      return result;
    };
    await press("space");
    const original = state.payload.path.at(-1)!;
    expect(original.text.length).toBeGreaterThan(0);
    expect(requests).toBe(0);
    const replace = api.rewriteNode;
    api.rewriteNode = async (...args) => {
      const result = await replace(...args);
      requestRewriteStop(state, () => undefined);
      return result;
    };
    await rewrite(true);
    expect(state.payload.path.at(-1)!.id).not.toBe(original.id);
    expect(requests).toBe(0);
  }), 30_000);

async function openClients(root: string, transport: "worker" | "http") {
  const dataDir = join(root, "data");
  const machineDir = join(root, "machine");
  await mkdir(machineDir, { mode: 0o700 });
  if (transport === "worker") {
    const host = await createWorkerHost({ dataDir, machineDir });
    return {
      reader: storyApiFromWorkerTransport(host.transport),
      writer: storyApiFromWorkerTransport(host.transport),
      dispose: () => host.dispose()
    };
  }
  const listener = await startHttpListener({ dataDir, port: 0, authStore: { stateRoot: machineDir } });
  const attach = await attachHttpServer(listener.origin, { stateRoot: machineDir });
  return {
    reader: createApi(attach.origin, undefined, attach),
    writer: createApi(attach.origin, undefined, attach),
    dispose: async () => { attach.dispose(); await listener.close(); }
  };
}

for (const conflict of ["edit", "delete", "rename", "rename during Accept"]) {
  test.skipIf(process.platform !== "linux")(`a remote ${conflict} invalidates the suggestion and restores navigation`, async () => {
    const root = await mkdtemp(join(tmpdir(), "1667-suggestions-"));
    const { reader, writer, dispose } = await openClients(root, conflict === "edit" ? "http" : "worker");
    const connection = createConnectionMonitor(reader);
    try {
      const { api, state, source, backend, cache, id, press, dispatch, preference, panel } = await terminalSession(connection.api, root);
      source.connection = connection;
      const stopRecovery = startRecoveryOrchestration({ state, source, backend, cache, repaint: () => undefined });
      try {
        await preference(id, true);
        if (conflict.startsWith("rename")) {
          const rename = async () => {
            const story = await writer.loadStory(id);
            await writer.patchFact(id, story.facts[0]!.id, { name: "Portcullis" });
          };
          if (conflict === "rename") {
            const suggest = reader.suggestFactStates!;
            reader.suggestFactStates = async (input) => { await rename(); return suggest(input); };
            await press("space");
          } else {
            await press("space");
            await press("s", false, true);
            await rename();
            const save = reader.createFactState!;
            reader.createFactState = async (...args) => {
              await dispatch("escape");
              await dispatch("f");
              await dispatch("x");
              return save(...args);
            };
            await press("a");
          }
          const deadline = Date.now() + 5_000;
          while ((state.payload.facts[0]!.name !== "Portcullis" || state.backendTask) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          if (conflict === "rename") await press("f");
          else expect(state.toast).toContain("delete this fact?");
          expect(panel(150)).toContain("Portcullis");
          await press("escape");
          expect((await writer.loadStory(id)).facts).toHaveLength(1);
          return;
        }
        await press("space");
        expect(panel()).toContain("1 suggestion");
        const current = await writer.loadStory(id);
        if (conflict === "edit") {
          await writer.editNode(id, current.path.at(-1)!, { text: "The gate remains shut." });
          await api.listStories();
          await press("s", false, true);
        } else {
          await press("m");
          expect(state.mode).toBe("MAP");
          await press("p", true);
          for (const character of "fact state suggestions") await press(character);
          await press("return");
          await writer.deleteNode(id, current.path.at(-1)!.id, 1);
        }
        expect(panel()).toContain("a accept");
        await press("a");
        const deadline = Date.now() + 5_000;
        while (state.payload.path.at(-1)?.text === current.path.at(-1)?.text && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(panel()).toContain("out of date");
        expect(panel()).not.toContain("a accept");
        expect((await writer.loadStory(id)).facts[0]!.states).toHaveLength(1);
        await press("escape");
        expect(state.mode).toBe("NAV");
      } finally {
        stopRecovery();
        backend.dispose();
      }
    } finally {
      connection.dispose();
      await dispose();
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
}
