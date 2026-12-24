import assert from "node:assert/strict";
import test from "node:test";
import { sha256 } from "../server/story-format.js";
import type { GenerationRecordSummary, ResolvedGenerationRecord } from "../shared/generation-record.js";
import type { ChatMessage } from "../shared/prompt-plan.js";
import { chapterStatus } from "../shared/rail-model.js";
import { nextRequestEstimate } from "../shared/request-projection.js";
import { deriveGenerationRuntime } from "../shared/runtime-settings.js";
import type { StoryPayload } from "../shared/types.js";
import { createContextActions } from "../web/src/context/actions.js";
import { composeDraftOf } from "../web/src/compose/state.js";
import type { DraftImage } from "../web/src/images/draft-image.js";
import { API_PROTOCOL_HEADERS, fetchWithApiProtocol } from "./http-test-client.js";
import { connectedState, fakeApi, linearPayload, storeOpenOn, waitFor } from "./web-story-fixtures.js";
import {
  doneStory, fakeModel, json, modelSettings, post, providerTest, seededStory, stream, testApp
} from "./provider-http-fixture.js";

const crossing = "the waves broke against the hull. ".repeat(530);

test("Memory favors the rare direction detail, fits the window and drops stale matches", () => {
  const story = linearPayload(["clue", "a", "b", "c", "d", "e", "f", "end", "future"]);
  const clue = story.path[0]!;
  clue.text = "dawn ".repeat(400) + "A compass of ivory lay under the deck.";
  for (const part of story.path.slice(1, -2)) part.text = "deck ".repeat(450);
  story.path.at(-2)!.text = "the deck went quiet.";
  story.path.at(-1)!.text = "An ivory compass in the future.";
  const request = {
    systemPrompt: "Keep the voice.", instruction: "Describe the ivory compass on deck.",
    operation: "continue" as const, targetId: "end", assistantPrefill: true, maxTokens: 512
  };
  const project = (contextWindow: number | null) => nextRequestEstimate(story, { ...request, contextWindow });
  const result = project(2_048);
  const memory = result.messages.find(({ content }) => content.startsWith("Memory"));
  assert.ok(memory);
  assert.match(memory.content, /\[Part 1\][^[]*compass of ivory/);
  assert.doesNotMatch(memory.content, /future|went quiet/);
  assert.ok(result.breakdown.memory <= Math.floor((2_048 - 512) / 5));
  assert.ok(result.tokens <= 2_048 - 512);
  assert.equal(project(32_768).breakdown.memory, 0);
  assert.equal(project(null).breakdown.memory, 0);

  clue.text = "dawn ".repeat(400) + "An empty tin.";
  const edited = nextRequestEstimate(story, { ...request, instruction: "Find the compass.", contextWindow: 2_048 });
  assert.equal(edited.breakdown.memory, 0);
  assert.ok(edited.tokens <= 2_048 - 512);
});

test("the window drops an old image with its part and reports the passage in Memory", () => {
  const image = { objectId: "a".repeat(64), mediaType: "image/png" as const, width: 1024, height: 1024, byteLength: 900 };
  const story = linearPayload(["map", "port"], {
    nodeOverrides: {
      map: { text: "The chart showed a reef.", imageAttachments: [image] },
      port: { text: "the harbor was quiet. ".repeat(48) }
    },
    chapterBreaks: [{ id: "break", parentPartId: "map", title: "Arrival", createdAt: new Date(0).toISOString() }]
  });
  const request = {
    systemPrompt: "", instruction: "Where was the reef?", operation: "continue" as const, targetId: "port",
    assistantPrefill: true, contextWindow: 1_536, maxTokens: 512, remoteModelId: "gpt-4o"
  };
  const result = nextRequestEstimate(story, request);
  assert.ok(result.tokens <= 1_024);
  assert.equal(result.breakdown.visual, 0);
  assert.ok(result.messages.some(({ content }) => content.startsWith("Memory") && content.includes("reef")));
  assert.equal(chapterStatus(result.chapters[0]), "Memory only");
  assert.equal(result.chapters[0]?.tokens, 0);
  const larger = nextRequestEstimate(story, { ...request, contextWindow: 2_048 });
  assert.equal(larger.breakdown.visual, 765);
  assert.equal(larger.breakdown.memory, 0);

  const retake = linearPayload(["map", "port", "take"], { nodeOverrides: {
    map: { text: "The chart showed a reef. " + "spray ".repeat(200) },
    take: { text: "An unused version.", imageAttachments: [image] }
  } });
  const replacement = nextRequestEstimate(retake, { ...request, targetId: "take", operation: "retake" });
  assert.ok(replacement.tokens <= 1_024);
  assert.equal(replacement.breakdown.visual, 765);
  assert.ok(replacement.messages.some(({ content }) => content.startsWith("Memory") && content.includes("reef")));
});

test("attaching and removing a web draft image changes history and Memory without typing", async (t) => {
  const story = linearPayload(["map", "port"], { nodeOverrides: {
    map: { text: "The chart showed a reef. " + "spray ".repeat(200) }
  } });
  const store = storeOpenOn(story, "port");
  const runtime = deriveGenerationRuntime({
    ...modelSettings("http://localhost"), model: "gpt-4o", contextWindow: 1_536, maxTokens: 512
  }, false);
  runtime.activeWriting = { ...runtime.activeWriting, defaultContinueDirection: "Where was the reef?" };
  store.set((state) => ({
    ...state,
    connection: connectedState(fakeApi().api),
    context: { ...state.context, runtime: { runtime, route: "prose", noModel: false } }
  }));
  t.after(createContextActions(store).start());
  await waitFor(() => store.get().context.projection !== null);
  const setImages = (images: DraftImage[]) => store.set((state) => ({
    ...state,
    compose: { ...state.compose, drafts: { [story.id]: { ...composeDraftOf(state.compose, story.id), images } } }
  }));
  const estimate = () => store.get().context.projection!.estimate;
  assert.equal(estimate().messages.at(-1)?.role, "assistant");
  setImages([{
    leaseId: "b".repeat(64), name: "chart.png", previewUrl: "blob:chart",
    attachment: { objectId: "a".repeat(64), mediaType: "image/png", width: 1024, height: 1024, byteLength: 900 }
  }]);
  assert.equal(estimate().breakdown.visual, 765);
  assert.equal(estimate().messages.at(-1)?.content, "Where was the reef?");
  assert.ok(estimate().messages.some(({ content }) => content.startsWith("Memory") && content.includes("reef")));
  setImages([]);
  assert.equal(estimate().breakdown.memory, 0);
  assert.equal(estimate().messages.at(-1)?.role, "assistant");
});

test("the last text pair can exceed the window without restoring the entire story", () => {
  const story = linearPayload(["early", "last"], { nodeOverrides: {
    early: { text: "A letter from the captain." },
    last: { text: crossing }
  } });
  const result = nextRequestEstimate(story, {
    systemPrompt: "", instruction: "Open the letter.", operation: "continue", targetId: "last",
    assistantPrefill: true, contextWindow: 1_536, maxTokens: 512
  });
  assert.equal(result.messages.at(-2)?.content, crossing);
  assert.equal(result.messages.at(-1)?.content, "Open the letter.");
  assert.ok(result.messages.every(({ content }) => !content.includes("captain")));
});

test("an image replaced by a summary can make the original history long enough to recall", () => {
  const story = linearPayload(["chart", "summary", "last"], { nodeOverrides: {
    chart: {
      text: "The chart showed a reef.",
      imageAttachments: [{ objectId: "a".repeat(64), mediaType: "image/png", width: 1024, height: 1024, byteLength: 900 }]
    },
    summary: { text: "The crew made landfall.", role: "summary" }
  } });
  const result = nextRequestEstimate(story, {
    systemPrompt: "", instruction: "Where was the reef?", operation: "continue", targetId: "last",
    assistantPrefill: true, contextWindow: 1_024, maxTokens: 512, remoteModelId: "gpt-4o"
  });
  assert.equal(result.breakdown.visual, 0);
  assert.ok(result.messages.some(({ content }) => content.startsWith("Memory") && content.includes("reef")));
  assert.ok(result.tokens <= 512);
});

test("Memory ranks a stronger match displaced from recent history above a weaker old match", () => {
  const story = linearPayload(["old", "recent", "last"], {
    nodeOverrides: {
      old: { text: "The wheel turned. " + "spray ".repeat(300) },
      recent: { text: "The ivory compass was broken. " + "sails ".repeat(50) },
      last: { text: "the wind died. " + "waves ".repeat(490) }
    }
  });
  const result = nextRequestEstimate(story, {
    systemPrompt: "", instruction: "Find the ivory compass by the wheel.", operation: "continue", targetId: "last",
    assistantPrefill: true, contextWindow: 1_536, maxTokens: 512
  });
  assert.ok(result.tokens <= 1_024);
  const memory = result.messages.find(({ content }) => content.startsWith("Memory"));
  assert.match(memory?.content ?? "", /\[Part 2\]\nThe ivory compass was broken/);
  assert.equal(result.messages.at(-2)?.content, story.path.at(-1)!.text);
});

test("a shorter Memory section leaves room for the previous full passage", () => {
  const story = linearPayload(["rose", "clue", "scene", "last"], { nodeOverrides: {
    rose: { text: "Isolde wore a white rose. " + "spray ".repeat(300) },
    clue: { text: "The lock was broken." },
    scene: { text: "footsteps ".repeat(320) + "Isolde walked away." },
    last: { text: "the wind died." }
  } });
  const result = nextRequestEstimate(story, {
    systemPrompt: "", instruction: "Check the lock.", operation: "continue", targetId: "last",
    assistantPrefill: true, contextWindow: 1_536, maxTokens: 512
  });
  assert.ok(result.tokens <= 1_024);
  assert.ok(result.messages.some(({ content }) => content === story.path[2]!.text));
  assert.ok(result.messages.some(({ content }) => content.includes("The lock was broken.")));
  assert.ok(result.messages.some(({ content }) => content === story.path[1]!.text));
});

test("a named chapter can recall omitted prose alongside a summary without repeating recent prose", () => {
  const story = linearPayload(["first", "crossing", "summary", "last"], {
    nodeOverrides: {
      first: { text: "The narwhal carried a silver bell." },
      crossing: { text: crossing },
      summary: { text: "The crew reached the ice.", role: "summary" },
      last: { text: "all hands waited." }
    },
    chapterBreaks: [{ id: "break", parentPartId: "summary", title: "Narwhal", createdAt: new Date(0).toISOString() }]
  });
  const result = nextRequestEstimate(story, {
    systemPrompt: "", instruction: "", operation: "continue", targetId: "last",
    assistantPrefill: true, contextWindow: 4_096, maxTokens: 512
  });
  assert.ok(result.messages.some(({ content }) => content.startsWith("Memory") && content.includes("silver bell")));
  assert.ok(result.messages.some(({ content }) => content === "The crew reached the ice."));
  assert.equal(result.messages.at(-1)?.content, "all hands waited.");
});

providerTest("Memory follows the requested parent through edits and a Retake, including the saved request", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, ["The sextant was a replica."]));
  const settings = modelSettings(model.baseUrl);
  const base = await testApp(t, settings, "1667-memory-");
  let story = await seededStory(base, "Departure.");
  const url = `${base}/api/stories/${story.id}`;
  const root = story.path[0]!.id;
  async function add(text: string, parentId = story.path.at(-1)!.id) {
    story = await json<StoryPayload>(`${url}/nodes`, post({ text, parentId }));
    return story.path.at(-1)!;
  }
  const instruction = "Where was the sextant hidden?";
  async function generate(genId: string, retake = false) {
    const target = story.path.at(-1)!;
    const estimate = nextRequestEstimate(story, {
      ...settings, assistantPrefill: true, instruction, targetId: target.id,
      operation: retake ? "retake" : "continue"
    });
    const response = await fetchWithApiProtocol(`${url}/continue`, post({
      genId, instruction, parentId: retake ? target.parentId : target.id
    }));
    story = doneStory(await response.text());
    const messages = model.requests.at(-1)!.messages as ChatMessage[];
    assert.deepEqual(messages, estimate.messages);
    const memory = messages.find(({ content }) => content.startsWith("Memory"));
    assert.ok(memory);
    assert.equal(memory.role, "system");
    assert.ok(estimate.tokens + settings.maxTokens <= settings.contextWindow!);
    assert.equal(estimate.breakdown.memory, 4 + Math.ceil(memory.content.length / 4));
    assert.ok(estimate.breakdown.memory <= 1_500);
    assert.deepEqual(messages.slice(-2), [
      { role: "assistant", content: "The ship reached port." },
      { role: "user", content: instruction }
    ]);
    return memory.content;
  }

  const original = await add("The sextant was under the hatch.");
  await add(crossing);
  await add("The ship reached port.");
  assert.match(await generate("first"), /under the hatch/);

  story = await json(`${url}/nodes/${original.id}`, {
    method: "PATCH",
    headers: { ...API_PROTOCOL_HEADERS, "content-type": "application/json" },
    body: JSON.stringify({ text: "The sextant was under the berth.", expectedTextHash: sha256(original.text) })
  });
  const edited = await generate("second", true);
  assert.match(edited, /under the berth/);
  assert.doesNotMatch(edited, /hatch|replica/);

  await add("The sextant was inside the stove.", root);
  await add(crossing);
  await add("The ship reached port.");
  const sibling = await generate("third");
  assert.match(sibling, /inside the stove/);
  assert.doesNotMatch(sibling, /hatch|berth|replica/);
  const records = `${url}/nodes/${story.path.at(-1)!.id}/generation-records`;
  const summaries = await json<GenerationRecordSummary[]>(records);
  const record = await json<ResolvedGenerationRecord>(`${records}/${summaries[0]!.id}`);
  assert.ok(record.prompt.entries.some((entry) => entry.source === "text" && entry.text === sibling));
});

providerTest("empty Continue recalls Fact keys and scene names while preserving the exact prefill", async (t) => {
  const model = await fakeModel(t, (_, response) => stream(response, ["rust."]));
  const settings = modelSettings(model.baseUrl);
  const base = await testApp(t, settings, "1667-memory-append-");
  let story = await seededStory(base, "The amulet held a drop of ink.");
  const url = `${base}/api/stories/${story.id}`;
  for (const text of ["Isolde wore a white rose.", crossing, "She turned to Isolde. The deck smelled of "]) {
    story = await json(`${url}/nodes`, post({ text, parentId: story.path.at(-1)!.id }));
  }
  story = await json(`${url}/facts`, post({ activation: "keyed", keys: ["amulet", "deck"], text: "The deck is dry." }));
  const leaf = story.path.at(-1)!;
  const response = await fetchWithApiProtocol(`${url}/continue`, post({
    genId: "append", instruction: "", appendTo: leaf.id, expectedTextHash: sha256(leaf.text)
  }));
  doneStory(await response.text());
  const messages = model.requests[0]!.messages as ChatMessage[];
  const memory = messages.find(({ content }) => content.startsWith("Memory"));
  assert.ok(memory);
  assert.match(memory.content, /drop of ink/);
  assert.match(memory.content, /white rose/);
  assert.doesNotMatch(memory.content, /deck smelled|waves broke/);
  assert.deepEqual(messages.at(-1), { role: "assistant", content: leaf.text });
});
