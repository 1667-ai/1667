import assert from "node:assert/strict";
import { textHash } from "../client/api.js";
import { createApi } from "../client/http-api.js";
import { attachHttpServer } from "../client/http-attach.js";
import { stoppedGenerationSaveBody } from "../shared/stopped-generation.js";
import { opaquePng } from "./image-fixtures.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest } from "./provider-http-fixture.js";
import { renderTemplate, sendSteps, setTokenRoute, step } from "./token-continuation-fixture.js";

function llamaModel(t: Parameters<typeof fakeModel>[0], reply: Parameters<typeof fakeModel>[1]) {
  return fakeModel(t, reply, renderTemplate);
}

providerTest("a token alternative prefills a sibling and places the new probabilities after the prefix", async (t) => {
  let closed = false;
  const model = await fakeModel(t, (body, response) => {
    if (body.with_pieces) {
      assert.deepEqual(body.content, [54]);
      response.writeHead(200, { "content-type": "application/json" });
      return void response.end(JSON.stringify({ tokens: [{ id: 54, piece: [182] }] }));
    }
    if (model.requests.length === 1) {
      const lights = step(" light", " glow");
      const merged = {
        ...step("灯", "Z", [231, 129, 175]), id: 47,
        top_logprobs: [{ id: 47, token: "", bytes: [175], logprob: -0.5 }, { token: "Z", logprob: -1 }]
      };
      const marker = {
        ...step("灯", "Z"), id: 47,
        top_logprobs: [{ id: 47, token: "<0xAF>", logprob: -0.5 }, { token: "Z", logprob: -1 }]
      };
      const missingSample = {
        ...step("家", "Z", [229, 174, 182]), id: 54,
        top_logprobs: [{ id: 99, token: "Z", bytes: [90], logprob: -0.1 }]
      };
      const buffered = { ...step("#x", "y"), top_logprobs: [{ token: "y", logprob: -0.1 }] };
      sendSteps(response, "Café😀灯\n灯\n lights.家#x", [
        step("Caf", "\n"), step("�", "a", [195]), step("", "", []), step("�", "b", [169]),
        step("", "c", [240, 159]), step("�", "d", [152, 128]),
        merged, step("<0x0A>", " ", [10]), marker, step("<0x0A>", "<0x09>"),
        { ...lights, top_logprobs: lights.top_logprobs.map((item, i) =>
          i === 1 ? { ...item, token: " ", bytes: [32, 195] } : item) },
        step("s.", "ed."), missingSample, step("", ""), buffered, step("", "extra")
      ]);
    } else {
      sendSteps(response, "ed. Café😀 glowed.", [step("ed.", "s."), step(" Café😀 glowed.", " Again.")]);
    }
  }, (body) => renderTemplate(body) + (closed ? "<|im_end|>" : ""));
  const prompts = () => model.requests.filter((body) => body.messages);
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-choice-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Café");
  const write = (target: Parameters<typeof api.continueStory>[3], genId: string, onDelta = (_s: string) => {}) =>
    api.continueStory(id, "Show the street.", genId, target, onDelta, new AbortController().signal);
  const first = await write({ parentId: null }, "original");
  assert.ok(first);
  const original = first.payload.path[0]!;
  const record = await api.getTokenProbabilities(id, original.id);
  assert.equal(record.steps.map((item) => item.token).join(""), original.text);
  const index = record.steps.findIndex((item) => item.token === " light");
  assert.deepEqual(record.steps.filter((item) => item.token === "灯").map((item) => item.alternatives), [[], []]);
  assert.equal(record.steps[index - 1]!.alternatives[2]!.token, "\t");
  assert.deepEqual(record.steps[index]!.alternatives.map((item) => item.token), [" light", " glow"]);
  const alternative = { sourceId: original.id, tokenIndex: index, alternativeIndex: 1, token: " glow" };
  const target = { parentId: null, expectedTextHash: await textHash(original.text), alternative };
  await assert.rejects(write({ ...target, expectedTextHash: "0".repeat(64) }, "stale"));
  await assert.rejects(write({ ...target, alternative: { ...alternative, token: "other" } }, "wrong"));
  await assert.rejects(write({ ...target, alternative: { ...alternative, tokenIndex: 1, token: "a" } }, "fragment"));
  await assert.rejects(write({ ...target, alternative: {
    ...alternative, tokenIndex: index + 2, alternativeIndex: 0, token: "Z"
  } }, "missing-sample"));
  await assert.rejects(write({ ...target, alternative: {
    ...alternative, tokenIndex: index + 4, alternativeIndex: 0, token: "y"
  } }, "buffered"));
  await assert.rejects(write({ ...target, alternative: {
    ...alternative, tokenIndex: index + 5, alternativeIndex: 2, token: "extra"
  } }, "empty"));
  await assert.rejects(write({ ...target, alternative: { ...alternative, alternativeIndex: 0, token: " light" } }, "sampled"));
  await setTokenRoute(api, model.baseUrl, "openai");
  await assert.rejects(write(target, "disabled"), /OpenAI/u);
  assert.equal(prompts().length, 1);
  await setTokenRoute(api, model.baseUrl);
  closed = true;
  await assert.rejects(write(target, "closed-template"), /assistant prefill/u);
  assert.equal(prompts().length, 1);
  assert.equal((await api.loadStory(id)).path[0]!.id, original.id);
  closed = false;
  let streamed = "";
  const second = await write(target, "sibling", (delta) => { streamed += delta; });
  assert.ok(second);
  assert.equal(prompts().length, 2);
  const messages = prompts()[1]!.messages as { role: string; content: string }[];
  assert.equal(prompts()[1]!.continue_final_message, true);
  assert.equal(prompts()[1]!.add_generation_prompt, false);
  assert.deepEqual(messages.at(-1), { role: "assistant", content: "Café😀灯\n灯\n glow" });
  assert.ok(!JSON.stringify(messages).includes("lights."));
  const sibling = second.payload.path[0]!;
  assert.notEqual(sibling.id, original.id);
  assert.equal(sibling.parentId, null);
  assert.equal(sibling.text, "Café😀灯\n灯\n glowed. Café😀 glowed.");
  assert.equal(streamed, sibling.text);
  assert.equal((await api.getTokenProbabilities(id, sibling.id)).textOffset, "Café😀灯\n灯\n glow".length);
  const [event] = await api.getGenerationRecords(id, sibling.id);
  assert.match(JSON.stringify(await api.getGenerationRecord(id, sibling.id, event!.id)), /Café😀灯\\n灯\\n glow/u);
  assert.equal((await api.switchLine(id, original.id)).path[0]!.text, original.text);
  assert.deepEqual(await api.getTokenProbabilities(id, original.id), record);
  const newline = await write({
    ...target, alternative: { ...alternative, tokenIndex: 0, alternativeIndex: 2, token: "\n" }
  }, "newline");
  assert.deepEqual((model.requests.at(-1)!.messages as unknown[]).at(-1), { role: "assistant", content: "\n" });
  assert.equal(newline!.payload.path[0]!.text, "\ned. Café😀 glowed.");
});

providerTest("only the prose supplies choices and an edit after the selected token stays on the original", async (t) => {
  const model = await llamaModel(t, (_body, response) => {
    if (model.requests.length === 1) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const [field, alternative] of [["reasoning_content", " luck"], ["content", " sun"]] as const) {
        const choice = {
          delta: { [field]: "The moon" },
          logprobs: { content: [step("The", "A"), step(" moon", alternative)] }
        };
        response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      }
      response.end("data: [DONE]\n\n");
    } else if (model.requests.length === 2) {
      sendSteps(response, " rose.", []);
    } else sendSteps(response, " set.", [step(" set.", " rose.")]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-prose-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Moon");
  const write = (target: Parameters<typeof api.continueStory>[3], genId: string) =>
    api.continueStory(id, "", genId, target, () => {}, new AbortController().signal);
  const first = (await write({ parentId: null }, "original"))!.payload.path[0]!;
  const record = await api.getTokenProbabilities(id, first.id);
  assert.equal(record.steps[1]!.alternatives[2]!.token, " sun");
  const appended = (await write({ appendTo: first.id, expectedTextHash: await textHash(first.text) }, "append"))!;
  const edited = (await api.editNode(id, appended.payload.path[0]!, { text: "The moon vanished." })).path[0]!;
  assert.ok(edited.attribution?.ranges.length);
  const sibling = await write({
    parentId: null, expectedTextHash: await textHash(edited.text),
    alternative: { sourceId: edited.id, tokenIndex: 1, alternativeIndex: 2, token: " sun" }
  }, "sibling");
  assert.equal(sibling!.payload.path[0]!.text, "The sun set.");
  assert.equal(sibling!.payload.path[0]!.attribution?.source, undefined);
  assert.deepEqual((await api.switchLine(id, edited.id)).path[0]!.attribution, edited.attribution);
});

providerTest("a complete token outside the OpenAI top choices can be replaced after switching to llama.cpp", async (t) => {
  const model = await llamaModel(t, (_body, response) => {
    if (model.requests.length === 1) {
      sendSteps(response, "Café", [
        step("Caf", "caf"),
        { ...step("é", "e", [195, 169]), top_logprobs: [{ token: "e", logprob: -0.1 }] }
      ]);
    } else sendSteps(response, " lights.", [step(" lights.", " doors.")]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-openai-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl, "openai");
  const { id } = await api.createStory("Café");
  const write = (target: Parameters<typeof api.continueStory>[3], genId: string) =>
    api.continueStory(id, "", genId, target, () => {}, new AbortController().signal);
  const original = (await write({ parentId: null }, "original"))!.payload.path[0]!;
  const record = await api.getTokenProbabilities(id, original.id);
  assert.deepEqual(record.steps[1]!.alternatives, [{ token: "e", logprob: -0.1 }]);
  await setTokenRoute(api, model.baseUrl);
  const sibling = await write({
    parentId: null, expectedTextHash: await textHash(original.text),
    alternative: { sourceId: original.id, tokenIndex: 1, alternativeIndex: 0, token: "e" }
  }, "sibling");
  assert.equal(sibling!.payload.path[0]!.text, "Cafe lights.");
});

providerTest("invalid bytes and partial sampled tokens do not hide later complete choices", async (t) => {
  const model = await fakeModel(t, (body, response) => {
    if (body.with_pieces) return void response.writeHead(404).end();
    const tail = step(" safe", " sound");
    const buffered = {
      ...step("#x", "y"), id: 47,
      top_logprobs: [{ id: 47, token: "x", logprob: -0.5 }, { token: "y", logprob: -1 }]
    };
    const suffix = {
      ...step("!x", "y", [33, 120]),
      top_logprobs: [{ token: "x", bytes: [120], logprob: -0.5 }, { token: "y", logprob: -1 }]
    };
    const partialStop = {
      ...step("</p", "i", [60, 47, 112]), id: 47,
      top_logprobs: [{ id: 48, token: "i", bytes: [105], logprob: -0.1 }]
    };
    sendSteps(response, "灯é#x!x é stays</p safe", [
      step("灯", "Z", [175]), step("<0xC3>", "a"), step("", ""), step("<0xA9>", "b"),
      buffered, suffix, step(" ", "z", [32, 195]), step("é", "e"), step(" stays", " was", [256]),
      partialStop, { ...tail, top_logprobs: tail.top_logprobs.map((item, index) =>
        index === 1 ? { ...item, token: "<0x41>", bytes: [-1] } : item) }
    ]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-bytes-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Bytes");
  const result = await api.continueStory(id, "", "original", { parentId: null }, () => {}, new AbortController().signal);
  const take = result!.payload.path[0]!;
  assert.equal(take.text, "灯é#x!x é stays</p safe");
  const { steps } = await api.getTokenProbabilities(id, take.id);
  assert.deepEqual(steps.map((entry) => entry.token), ["灯", "é", "#x", "!x", " ", "é", " stays", "</p", " safe"]);
  assert.deepEqual(steps.map((entry) => entry.alternatives.map((item) => item.token)), [
    [], [], [], [], [], [], [], [], [" safe", " sound"]
  ]);
});

providerTest("one token lookup distinguishes stop text from complete samples outside the top choices", async (t) => {
  let lookups = 0;
  let generations = 0;
  const model = await fakeModel(t, (body, response) => {
    if (body.with_pieces) {
      lookups++;
      const pieces = new Map([[42, "She"], [47, "Chapter"], [48, "."]]);
      const ids = body.content as number[];
      assert.deepEqual(ids, [42, generations === 1 ? 47 : 48]);
      response.writeHead(200, { "content-type": "application/json" });
      return void response.end(JSON.stringify({ tokens: ids.map((id) => ({ id, piece: pieces.get(id) })) }));
    }
    generations++;
    assert.deepEqual(body.stop, generations === 1 ? ["\nChapter"] : undefined);
    const buffered = {
      ...step("\nShe", "He", [10, 83, 104, 101]), id: 42,
      top_logprobs: [{ id: 98, token: "He", logprob: -0.1 }]
    };
    const period = {
      ...step(".", "Part", [46]), id: generations === 1 ? 47 : 48,
      top_logprobs: [{ id: 99, token: "Part", logprob: -0.1 }]
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    const choice = { delta: { content: "End\nShe." }, logprobs: { content: [step("End", "Start"), buffered, period] } };
    response.write("data: " + JSON.stringify({ choices: [choice] }) + "\n\n");
    const reason = generations === 1 ? "stop" : "length";
    response.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: reason }] }) + "\n\n");
    response.end("data: [DONE]\n\n");
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-stop-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl, "llama-cpp", ["\nChapter"]);
  const { id } = await api.createStory("Last sentence");
  for (const reason of ["stop", "length"]) {
    if (reason === "length") await setTokenRoute(api, model.baseUrl, "llama-cpp", []);
    const result = await api.continueStory(id, "", reason, { parentId: null }, () => {}, new AbortController().signal);
    const take = result!.payload.path[0]!;
    const { steps } = await api.getTokenProbabilities(id, take.id);
    assert.equal(take.text, "End\nShe.");
    assert.equal(steps[0]!.alternatives[2]!.token, "Start");
    assert.deepEqual(steps[1]!.alternatives, []);
    assert.deepEqual(steps[2]!.alternatives.map((item) => item.token), reason === "stop" ? [] : ["Part"]);
  }
  assert.equal(lookups, 2);
});

providerTest("a buffered closing quote cannot use the probabilities of a matching quote in a stop", async (t) => {
  const model = await fakeModel(t, (_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const quote = {
      ...step('"', "She", [34]), id: 1,
      top_logprobs: [{ id: 1, token: '"', bytes: [34], logprob: -0.5 }, { id: 42, token: "She", logprob: -1 }]
    };
    for (const [index, item] of [quote, step("End", "Start"), quote].entries()) {
      const choice = { delta: { content: item.token }, logprobs: { content: [item] }, finish_reason: null };
      const timings = index === 2 ? { predicted_n: 4 } : undefined;
      response.write("data: " + JSON.stringify({ choices: [choice], timings }) + "\n\n");
    }
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    response.end("data: [DONE]\n\n");
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-quotes-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl, "llama-cpp", ['\n"']);
  const { id } = await api.createStory("Dialogue");
  const result = await api.continueStory(id, "", "quotes", { parentId: null }, () => {}, new AbortController().signal);
  const take = result!.payload.path[0]!;
  const { steps } = await api.getTokenProbabilities(id, take.id);
  assert.equal(take.text, '"End"');
  assert.equal(steps[0]!.alternatives[1]!.token, "She");
  assert.deepEqual(steps.at(-1)!.alternatives, []);
});

providerTest("a trimmed token outside the top choices keeps its distinct boundary alternatives", async (t) => {
  const model = await llamaModel(t, (_body, response) => {
    if (model.requests.length === 1) {
      sendSteps(response, " The moon ", [
        { ...step(" The", "The"), logprob: -3, top_logprobs: [{ token: "The", logprob: -0.5 }] },
        { ...step(" moon ", " moon"), logprob: -4, top_logprobs: [{ token: " moon", logprob: -0.7 }] }
      ]);
    } else sendSteps(response, " rose.", [step(" rose.", " sank.")]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-edge-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Moon");
  const write = (target: Parameters<typeof api.continueStory>[3], genId: string) =>
    api.continueStory(id, "", genId, target, () => {}, new AbortController().signal);
  const first = await write({ parentId: null }, "original");
  const source = first!.payload.path[0]!;
  assert.equal(source.text, "The moon");
  for (const [tokenIndex, token] of ["The", " moon"].entries()) {
    const result = await write({
      parentId: null, expectedTextHash: await textHash(source.text),
      alternative: { sourceId: source.id, tokenIndex, alternativeIndex: 0, token }
    }, `edge-${tokenIndex}`);
    assert.equal(result!.payload.path[0]!.text, tokenIndex === 0 ? "The rose." : "The moon rose.");
    await api.switchLine(id, source.id);
  }
});

providerTest("stopping preserves an alternative's leading space and keeps interior spacing choices distinct", async (t) => {
  const model = await llamaModel(t, (_body, response) => {
    if (model.requests.length === 1) {
      const moon = step(" moon", "moon");
      const first = step(" The", " A");
      first.top_logprobs[1] = { token: "The", logprob: -1 };
      sendSteps(response, " The moon rose.#x", [
        first, { ...moon, top_logprobs: moon.top_logprobs.slice(1) }, step(" rose.", " set."),
        step("", ""), { ...step("#x", "y"), top_logprobs: [{ token: "y", logprob: -0.1 }] }
      ]);
    } else if (model.requests.length === 2) {
      sendSteps(response, "beam.", [step("beam.", "light.")]);
    } else {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('data: {"choices":[{"delta":{"content":" star rose. "},"finish_reason":null}]}\n\n');
    }
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-stop-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Stars");
  const image = await api.stageStoryImage(id, "image/png", await opaquePng(4, 4));
  const first = await api.continueStory(id, "Begin.", "original", { parentId: null }, () => {},
    new AbortController().signal, undefined, [{ leaseId: image.leaseId, objectId: image.attachment.objectId }]);
  const original = first!.payload.path[0]!;
  const target = { parentId: null, expectedTextHash: await textHash(original.text) };
  const aligned = await api.getTokenProbabilities(id, original.id);
  assert.equal(aligned.steps.at(-1)!.token, "#x");
  assert.deepEqual(aligned.steps.at(-1)!.alternatives, []);
  await assert.rejects(api.continueStory(id, "Begin.", "sampled", {
    ...target, alternative: { sourceId: original.id, tokenIndex: 0, alternativeIndex: 0, token: " The" }
  }, () => {}, new AbortController().signal));
  assert.equal(model.requests.length, 1);
  const fused = await api.continueStory(id, "Begin.", "fused", {
    ...target, alternative: { sourceId: original.id, tokenIndex: 1, alternativeIndex: 1, token: "moon" }
  }, () => {}, new AbortController().signal);
  assert.equal(fused!.payload.path[0]!.text, "Themoonbeam.");
  assert.deepEqual(fused!.payload.path[0]!.imageAttachments, [image.attachment]);
  await api.switchLine(id, original.id);
  const cancel = new AbortController();
  let arrived = "";
  const stopped = await api.continueStory(id, "Begin.", "partial", {
    ...target, alternative: { sourceId: original.id, tokenIndex: 0, alternativeIndex: 2, token: " A" }
  }, (text) => { arrived += text; cancel.abort(); }, cancel.signal);
  assert.equal(stopped, null);
  assert.equal(arrived, " A star rose. ");
  await assert.rejects(api.createNode(id, { parentId: null, text: " A ", instruction: "Begin.", genId: "partial" }),
    /complete prefill/u);
  assert.equal((await api.loadStory(id)).path[0]!.id, original.id);
  // Stop can reach the server after another delta has already been sent.
  const body = stoppedGenerationSaveBody({ mode: "take", parentId: null, prefilled: true }, "partial", "Begin.",
    arrived.slice(0, " A star".length));
  assert.ok(body && body.parentId === null);
  await assert.rejects(api.createNode(id, { ...body, parentId: original.id }), /parent/u);
  const saved = (await api.createNode(id, body)).path[0]!;
  assert.equal(saved.text, " A star");
  assert.deepEqual(saved.imageAttachments, [image.attachment]);
  assert.equal((await api.getGenerationRecords(id, saved.id)).length, 1);
  assert.equal((await api.createNode(id, body)).path[0]!.id, saved.id);
  const expired = stoppedGenerationSaveBody({ mode: "take", parentId: null, prefilled: true }, "expired", "Begin.", arrived);
  assert.ok(expired);
  await assert.rejects(api.createNode(id, expired), /no longer has the stopped prefill/u);
  assert.equal((await api.loadStory(id)).path[0]!.id, saved.id);
});

providerTest("a failed alternative leaves the line intact, and a retry keeps the writer's prefix", async (t) => {
  const model = await llamaModel(t, (_body, response) => {
    if (model.requests.length === 1) {
      sendSteps(response, "bright", [step("bright", "dim")]);
    } else if (model.requests.length === 2) {
      sendSteps(response, " moon rose.", [step(" moon", " sun"), step(" rose.", " set.")]);
    } else if (model.requests.length === 3) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Invalid request." } }));
    } else if (model.requests.length === 4) {
      sendSteps(response, " ", [step(" ", " a")]);
    } else if (model.requests.length === 6) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('data: {"choices":[{"delta":{"content":" sank"},"finish_reason":null}]}\n\n');
    } else {
      sendSteps(response, " set.", [step(" set.", " rose.")]);
    }
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-token-retry-");
  const attach = await attachHttpServer(base);
  t.after(() => attach.dispose());
  const api = createApi(base, undefined, attach);
  await setTokenRoute(api, model.baseUrl);
  const { id } = await api.createStory("Stars");
  const parent = (await api.createNode(id, { parentId: null, text: "Stars faded." })).path[0]!;
  const initial = (await api.createNode(id, { parentId: parent.id, text: "A full" })).path[1]!;
  const edited = (await api.editNode(id, initial, { text: "The full" })).path[1]!;
  await api.rewriteNode(id, edited.id, {
    start: 4, end: 8, expected: "full", instruction: "Describe the light.", attemptId: crypto.randomUUID()
  }, () => {}, new AbortController().signal);
  const draft = (await api.loadStory(id)).path[1]!;
  assert.deepEqual(draft.rewrittenSpans, [{ start: 4, end: 10 }]);
  assert.deepEqual(draft.attribution?.ranges, [{ start: 0, end: 3 }]);
  const first = await api.continueStory(id, "", "append", {
    appendTo: draft.id, expectedTextHash: await textHash(draft.text)
  }, () => {}, new AbortController().signal);
  const original = first!.payload.path[1]!;
  assert.equal(original.text, "The bright moon rose.");
  const oldLine = await api.createNode(id, { parentId: original.id, text: "Wolves howled." });
  const target = {
    parentId: parent.id, expectedTextHash: await textHash(original.text),
    alternative: { sourceId: original.id, tokenIndex: 0, alternativeIndex: 2, token: " sun" }
  };
  let streamed = "";
  const write = (genId: string) => api.continueStory(id, "", genId, target, (delta) => { streamed += delta; },
    new AbortController().signal);
  await assert.rejects(write("failed"));
  assert.equal(streamed, "");
  await assert.rejects(write("blank"));
  assert.equal(streamed, "");
  assert.deepEqual((await api.loadStory(id)).path, oldLine.path);
  const second = await write("retry");
  assert.ok(second);
  const messages = model.requests.at(-1)!.messages as { role: string; content: string }[];
  assert.deepEqual(messages.at(-1), { role: "assistant", content: "The bright sun" });
  assert.doesNotMatch(JSON.stringify(messages), /Wolves howled|moon rose/u);
  assert.equal(streamed, "The bright sun set.");
  assert.deepEqual(second.payload.path.map((part) => part.text), ["Stars faded.", streamed]);
  assert.equal(second.payload.path[1]!.parentId, parent.id);
  assert.deepEqual(second.payload.path[1]!.attribution, draft.attribution);
  assert.deepEqual(second.payload.path[1]!.rewrittenSpans, draft.rewrittenSpans);
  const previous = await api.switchLine(id, original.id);
  assert.deepEqual(previous.path.map((part) => part.text), ["Stars faded.", "The bright moon rose.", "Wolves howled."]);
  const stop = new AbortController();
  let partial = "";
  const stopped = await api.continueStory(id, "", "stopped", target, (delta) => {
    partial += delta;
    stop.abort();
  }, stop.signal);
  assert.equal(stopped, null);
  const body = stoppedGenerationSaveBody({ mode: "take", parentId: parent.id, prefilled: true }, "stopped", "", partial);
  assert.ok(body && body.parentId === parent.id);
  await assert.rejects(api.createNode(id, { ...body, parentId: null }), /parent/u);
  const saved = (await api.createNode(id, body)).path[1]!;
  assert.equal(saved.text, "The bright sun sank");
  assert.deepEqual(saved.attribution, draft.attribution);
  assert.deepEqual(saved.rewrittenSpans, draft.rewrittenSpans);
});
