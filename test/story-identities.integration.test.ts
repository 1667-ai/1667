import assert from "node:assert/strict";
import test from "node:test";
import { createApi } from "../client/http-api.js";
import { copyStoryLine, pasteRequest } from "../client/story-line-copy.js";
import { opaquePng } from "./image-fixtures.js";
import { attachHttpServer } from "../client/http-attach.js";
import { findCreatedTake } from "../shared/created-take.js";
import { createdFact } from "../shared/created-fact.js";
import { factStateDiff } from "../shared/fact-view.js";
import { textRevisionId } from "../server/story-format.js";
import { buildStoryPayload } from "../server/story-payload.js";
import { contextSlice, activePath } from "../shared/story-tree.js";
import { pasteStoryLine } from "../server/story-nodes.js";
import { selectFactConsistencyParts } from "../shared/fact-consistency.js";
import { FACT_CONSISTENCY_RUN_WRITE_VERSION } from "../shared/fact-consistency-release.js";
import { stoppedGenerationSaveBody } from "../shared/stopped-generation.js";
import type { Story, StoryPayload } from "../shared/types.js";
import { factConsistencyFindingStatus, factConsistencyRunView } from "../tui/src/fact-consistency-check.js";
import { findingRows } from "../web/src/factcheck/model.js";
import { planContinue } from "../web/src/generation/plan.js";
import { continuationTargetLabel } from "../web/src/compose/target.js";
import { currentDataFormatTestApp, fakeModel, modelSettings, providerTest, stream } from "./provider-http-fixture.js";

providerTest("creation responses identify a take, a Fact batch and a state even when display text collides", async (t) => {
  const model = await fakeModel(t, () => assert.fail("Writing by hand needs no provider"));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-identity-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("One opening");
  const first = await api.createNode(id, { parentId: null, text: "Opening.\nLeft." });
  const second = await api.createNode(id, { parentId: null, text: "Opening.\nRight." });
  const third = await api.createNode(id, { parentId: null, text: "Third." });
  assert.equal(first.createdNodeId, first.path[0]!.id);
  assert.equal(second.createdNodeId, second.path[0]!.id);
  const lookup = (payload: StoryPayload) => findCreatedTake(payload, new Set(), null, "", "Opening.\nLeft.");
  assert.equal(lookup({ ...third, createdNodeId: first.createdNodeId })?.id, first.path[0]!.id);
  assert.equal(lookup(await api.loadStory(id)), undefined);
  const identical = await api.createNode(id, { parentId: null, text: "Opening.\nLeft." });
  assert.equal(lookup(identical)?.id, identical.createdNodeId);
  assert.equal(lookup(await api.loadStory(id)), undefined);
  const batch = await api.createFact(id, { facts: [{ text: "Rain." }, { text: "Rain." }] });
  assert.deepEqual(batch.createdFactIds, batch.facts.map(fact => fact.id));
  assert.equal(createdFact(batch, { text: "Rain." }, new Set())?.id, batch.facts[0]!.id);
  assert.equal(createdFact(await api.loadStory(id), { text: "Rain." }, new Set()), null);
  const amended = await api.createFactState!(id, batch.facts[1]!.id, { anchorPartId: third.path[0]!.id, text: "Snow." });
  assert.equal(amended.createdFactStateId, amended.facts[1]!.states.at(-1)!.id);
  const sibling = await api.createFactState!(id, batch.facts[1]!.id, { anchorPartId: second.path[0]!.id, text: "Sun." });
  const comparison = factStateDiff(sibling.facts[1]!, 2, sibling);
  assert.equal(comparison?.newText, "Sun.");
  assert.equal(comparison?.oldText, "Rain.", "a sibling's Snow state never applied on this line");
  assert.equal((await api.loadStory(id)).createdFactStateId, undefined);
});

providerTest("Aside keeps the original part reference and displays the position of its take", async (t) => {
  const model = await fakeModel(t, (_body, response) => stream(response, ["Daybreak."]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-aside-position-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Daybreak");
  const root = (await api.createNode(id, { parentId: null, text: "Night." })).path[0]!;
  const child = (await api.createNode(id, { parentId: root.id, text: "Dawn." })).path[1]!;
  const anchor = { partId: root.id, takeId: child.id };
  await api.askAsideV2!({ storyId: id, anchor, question: "What time is it?" }, () => {}, undefined,
    new AbortController().signal);
  const read = await api.getAsideV2!({ storyId: id, anchor });
  assert.deepEqual(read?.sessions[0]?.anchor, anchor);
  assert.equal(read?.anchors[0]?.partNumber, 2);
});

providerTest("Retake addresses the selected take, including a root, and rejects a stale or unrelated source before dispatch", async (t) => {
  const model = await fakeModel(t, (_body, response) => stream(response, ["A different morning."]));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-retake-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Morning");
  const story = await api.createNode(id, { parentId: null, text: "Dawn." });
  const root = story.path[0]!;
  const request = (parentId: string | null, retakeId: string) =>
    api.continueStory(id, "", crypto.randomUUID(), { parentId, retakeId }, () => {}, new AbortController().signal);
  const plan = await planContinue(story, { focusedPartId: root.id, retakeNode: root });
  assert.deepEqual(plan.target, { mode: "take", parentId: null, retakeId: root.id });
  const withImage = await planContinue(story, { focusedPartId: root.id, forceTake: true });
  assert.deepEqual(withImage.target, { mode: "take", parentId: root.id });
  assert.equal(continuationTargetLabel(story, root.id, "", true), "→ after part 1");
  await assert.rejects(request(root.id, root.id));
  assert.equal(model.requests.length, 0);
  const replaced = await request(null, root.id);
  assert.ok(replaced);
  assert.equal(replaced.payload.path.length, 1);
  assert.notEqual(replaced.payload.path[0]!.id, root.id);
  await assert.rejects(request(null, root.id));
  assert.equal(model.requests.length, 1);
});

providerTest("only a Retake inherits images from the selected root or child", async (t) => {
  const model = await fakeModel(t, (_body, response) => stream(response, ["Sunrise."]));
  const settings = { ...modelSettings(model.baseUrl), model: "gpt-4o", contextWindow: 8192 };
  const base = await currentDataFormatTestApp(t, settings, "1667-image-retake-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Daybreak");
  const generate = async (parentId: string | null, retakeId?: string, width?: number) => {
    const staged = width && await api.stageStoryImage(id, "image/png", await opaquePng(width, 8));
    const target = { parentId, ...(retakeId === undefined ? {} : { retakeId }) };
    const result = await api.continueStory(id, "Describe it.", crypto.randomUUID(), target, () => {},
      new AbortController().signal, {},
      staged ? [{ leaseId: staged.leaseId, objectId: staged.attachment.objectId }] : undefined);
    assert.ok(result);
    return result.payload.path.at(-1)!;
  };
  const first = await generate(null, undefined, 8);
  const root = await generate(null, first.id);
  assert.equal(first.imageAttachments?.[0]?.width, 8);
  assert.deepEqual(root.imageAttachments, first.imageAttachments);
  const child = await generate(root.id, undefined, 16);
  assert.equal(child.imageAttachments?.[0]?.width, 16);
  const retaken = await generate(root.id, child.id);
  assert.deepEqual(retaken.imageAttachments, child.imageAttachments);
  const branch = await generate(root.id);
  assert.equal(branch.imageAttachments, undefined);
  // Both branches see the root in context. Only the Retake sees the child's image.
  const images = model.requests.map(body => JSON.stringify(body).match(/data:image\/png;base64,[^"]+/g));
  assert.equal(images[0]?.length, 1);
  assert.equal(images[2]?.length, 2);
  assert.deepEqual(images[1], images[0]);
  assert.deepEqual(images[3], images[2]);
  assert.deepEqual(images[4], images[0]);
});

providerTest("stopping an image Retake keeps the source image on its partial sibling", async (t) => {
  let first = true;
  const model = await fakeModel(t, (_body, response) => {
    if (first) {
      first = false;
      stream(response, ["Sunrise."]);
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"content":"Dawn broke."},"finish_reason":null}]}\n\n');
  });
  const settings = { ...modelSettings(model.baseUrl), model: "gpt-4o", contextWindow: 8192 };
  const base = await currentDataFormatTestApp(t, settings, "1667-retake-stop-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Daybreak");
  const image = await api.stageStoryImage(id, "image/png", await opaquePng(8, 8));
  const initial = await api.continueStory(id, "Begin.", "initial", { parentId: null }, () => {},
    new AbortController().signal, {}, [{ leaseId: image.leaseId, objectId: image.attachment.objectId }]);
  const target = { parentId: null, retakeId: initial!.payload.path[0]!.id };
  const stop = new AbortController();
  let partial = "";
  await api.continueStory(id, "Begin.", "retake", target, text => { partial += text; stop.abort(); }, stop.signal);
  const body = stoppedGenerationSaveBody({ ...target, mode: "take" }, "retake", "Begin.", partial);
  assert.ok(body && body.parentId === null);
  const saved = await api.createNode(id, body);
  assert.notEqual(saved.path[0]!.id, target.retakeId);
  assert.deepEqual(saved.path[0]!.imageAttachments, [image.attachment]);
});

providerTest("paste checks the copied text even when the last take and line length stay the same", async (t) => {
  const model = await fakeModel(t, () => assert.fail("Copy and paste need no provider"));
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-copy-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Line");
  const start = (await api.createNode(id, { parentId: null, text: "Start." })).path[0]!;
  const child = (await api.createNode(id, { parentId: start.id, text: "Red." })).path[1]!;
  const line = await api.createNode(id, { parentId: child.id, text: "End." });
  const copied = copyStoryLine(line, start.id);
  assert.ok(copied);
  const changed = await api.editNode(id, child, { text: "Blue." });
  const updated = copyStoryLine(changed, start.id);
  assert.ok(updated);
  const target = await api.createNode(id, { parentId: null, text: "Here." });
  const paste = async (clip: typeof copied) => api.pasteStoryLine(id, target.path[0]!.id, await pasteRequest(clip));
  await assert.rejects(paste(copied), /changed since it was copied/);
  assert.equal((await api.loadStory(id)).nodes.length, target.nodes.length);
  const pasted = await paste(updated);
  assert.deepEqual(pasted.path.map(node => node.text), ["Here.", "Blue.", "End."]);
  assert.equal(pasted.createdNodeId, pasted.path[1]!.id);
  const cut = await api.takeFromCut(id, pasted.path[1]!.id, { offset: 4, expected: "Blue" });
  assert.equal(cut.createdNodeId, cut.path.at(-1)!.id);
  assert.equal(cut.path.at(-1)!.text, "Blue");
});

providerTest("new findings use the release format and both readers respect the saved evidence", async (t) => {
  const model = await fakeModel(t, (body, response) => {
    const marker = JSON.stringify(body).match(/\[\[fact-consistency-complete-[a-f0-9]+\]\]/u)?.[0];
    assert.ok(marker);
    stream(response, ["FACT: 1\nQUOTE: blue moon\nSTATEMENT: The moon was red.\n" + marker]);
  });
  const base = await currentDataFormatTestApp(t, modelSettings(model.baseUrl), "1667-revisions-");
  const connection = await attachHttpServer(base);
  t.after(() => connection.dispose());
  const api = createApi(base, undefined, connection);
  const { id } = await api.createStory("Moonlight");
  const text = "She saw a blue moon.";
  const root = (await api.createNode(id, { parentId: null, text })).path[0]!;
  const fact = (await api.createFact(id, { text: "The moon is red." })).facts[0]!;
  const input = { storyId: id, focusedPartId: root.id, scope: "story-line" as const };
  const { planToken } = await api.planFactConsistency!(input);
  await api.checkFactConsistency!({ ...input, planToken });
  const run = await api.getFactConsistencyRun!(id);
  assert.ok(run);
  const finding = { fact_id: fact.id, quote: "blue moon", statement: "The moon was red." };
  const evidence = {
    stateId: fact.states[0]!.id,
    stateRevisionId: textRevisionId("The moon is red."),
    takeRevisionId: textRevisionId(text)
  };
  const version1Run = {
    ...run, schemaVersion: 1 as const, parts: [{ ...run.parts[0]!, findings: [finding] }]
  };
  const version2Run = {
    ...run, schemaVersion: 2 as const, parts: [{ ...run.parts[0]!, findings: [{ ...finding, evidence }] }]
  };
  assert.equal(run.schemaVersion, FACT_CONSISTENCY_RUN_WRITE_VERSION);
  assert.deepEqual(run.parts[0]!.findings, run.schemaVersion === 1 ? [finding] : [{ ...finding, evidence }]);
  const status = (payload: StoryPayload, version1: string, version2 = version1) => {
    for (const [report, expected] of [[version1Run, version1], [version2Run, version2]] as const) {
      assert.equal(findingRows(report, payload)[0]!.status, expected);
      const row = factConsistencyRunView(report, payload).findings[0]!;
      assert.equal(factConsistencyFindingStatus(payload, row), expected);
    }
  };
  status(await api.loadStory(id), "current");
  const other = await api.createFact(id, { text: "An unrelated note." });
  status(other, "current");
  const edited = await api.editNode(id, root, { text: text + " It was late." });
  status(edited, "current", "stale");
  const replaced = await api.editNode(id, edited.path[0]!, { text: "She saw stars." });
  status(replaced, "stale");
  status(await api.editNode(id, replaced.path[0]!, { text }), "current");
  const anchored = await api.createFactState!(id, fact.id, { anchorPartId: root.id, text: "The moon is red." });
  status(anchored, "current", "stale");
  status(await api.deleteFactState!(id, fact.id, anchored.facts[0]!.states.at(-1)!.id), "current");
  status(await api.patchFact(id, fact.id, { text: "The moon is blue." }), "current", "stale");
  status(await api.deleteFact(id, fact.id), "current", "stale");
  assert.equal(model.requests.length, 1);
});

test("a pasted summary resets context and stays out of prose consistency checks", () => {
  const time = "2026-01-01T00:00:00.000Z";
  const common = { createdAt: time, instruction: "", model: "test", activeChildId: null };
  const story: Story = {
    id: "story", title: "Test", createdAt: time, updatedAt: time, activeRootId: "root",
    nodes: [
      { ...common, id: "root", parentId: null, activeChildId: "recap", text: "Old." },
      { ...common, id: "recap", parentId: "root", role: "summary", text: "Summary." },
      { ...common, id: "dest", parentId: null, text: "Other." }
    ],
    chapterBreaks: [], recentNodeIds: [], tags: [],
    facts: [{ id: "f", tag: null, activation: "always", keys: [], createdAt: time, updatedAt: time,
      states: [{ id: "s", text: "Always.", createdAt: time, updatedAt: time }] }]
  };
  pasteStoryLine(story, "root", "dest", "recap");
  assert.deepEqual(contextSlice(activePath(story)).map(node => node.text), ["Summary."]);
  assert.deepEqual(buildStoryPayload(story).path.map(node => node.text), ["Other.", "Summary."]);
  const selection = selectFactConsistencyParts({ story, focusedPartId: "dest", scope: "story-line" });
  assert.deepEqual(selection.map(part => part.text), ["Other."]);
  const recap = activePath(story)[1]!;
  recap.activeChildId = "next";
  story.nodes.push({ ...common, id: "next", parentId: recap.id, text: "Next." });
  story.chapterBreaks.push({ id: "after-recap", parentPartId: recap.id, title: "Next", createdAt: time });
  const chapter = selectFactConsistencyParts({ story, focusedPartId: "next", scope: "chapter" });
  assert.deepEqual(chapter.map(part => part.text), ["Next."]);
});
