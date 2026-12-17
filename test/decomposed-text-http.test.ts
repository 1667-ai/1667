import assert from "node:assert/strict";
import test from "node:test";
import { firstFactText } from "../shared/fact-state.js";
import type { StoryPayload } from "../shared/types.js";
import { API_PROTOCOL_HEADERS } from "./http-test-client.js";
import { json, testApp } from "./story-server-fixture.js";

const linuxTest = process.platform === "linux" ? test : test.skip;

// Text pasted from some sources arrives decomposed: "e" and a combining
// diaeresis instead of one "ë". The writer sees the same name either way.
const DECOMPOSED = "Zoë";
const COMPOSED = "Zoë";

linuxTest("Decomposed writer text is saved composed, and the story keeps saving", async (t) => {
  const base = await testApp(t, "1667-decomposed-text-");
  const stories = `${base}/api/stories`;
  const created = await json<StoryPayload>(stories, send("POST", { title: `${DECOMPOSED} and the lamp` }));
  assert.equal(created.title, `${COMPOSED} and the lamp`);
  const id = created.id;

  let story = await json<StoryPayload>(`${stories}/${id}/nodes`, send("POST", { parentId: null, text: "The lamp was lit." }));
  const root = story.path.at(-1)!;
  story = await json<StoryPayload>(`${stories}/${id}/nodes`, send("POST", {
    parentId: root.id,
    text: "She climbed the stair.",
    instruction: `Write about ${DECOMPOSED}`
  }));
  const leaf = story.path.at(-1)!;

  await json(`${stories}/${id}`, send("PATCH", { title: `${DECOMPOSED} renamed` }));
  await json(`${stories}/${id}/chapter-breaks`, send("POST", { parentPartId: root.id, title: `${DECOMPOSED} climbs` }));
  await json(`${stories}/${id}/chapter-breaks`, send("PATCH", { title: `${DECOMPOSED} begins` }));
  await json(`${stories}/${id}/tags/${leaf.id}`, send("PUT", { name: `${DECOMPOSED}'s line`, status: "Canon" }));
  await json(`${stories}/${id}/authors-note`, send("PUT", { note: `Keep ${DECOMPOSED} quiet.` }));
  await json(`${stories}/${id}/author-brief`, send("PUT", { brief: `Close on ${DECOMPOSED}.` }));
  story = await json<StoryPayload>(`${stories}/${id}/facts`, send("POST", {
    name: DECOMPOSED,
    tag: DECOMPOSED,
    text: `${DECOMPOSED} keeps the lamp.`,
    keys: [DECOMPOSED, `/${DECOMPOSED}'s/i`],
    secondaryKeys: ["lamp"]
  }));
  const factId = story.facts[0]!.id;
  await json(`${stories}/${id}/facts/${factId}/states`, send("POST", {
    text: `${DECOMPOSED} climbs the stair.`,
    anchorPartId: leaf.id
  }));

  const saved = await json<StoryPayload>(`${stories}/${id}`, { headers: API_PROTOCOL_HEADERS });
  assert.equal(saved.title, `${COMPOSED} renamed`);
  assert.equal(saved.path.at(-1)!.instruction, `Write about ${COMPOSED}`);
  assert.equal(saved.chapterBreaks[0]!.title, `${COMPOSED} climbs`);
  assert.equal(saved.firstChapterTitle, `${COMPOSED} begins`);
  assert.equal(saved.tags[0]!.name, `${COMPOSED}'s line`);
  assert.equal(saved.authorsNote, `Keep ${COMPOSED} quiet.`);
  assert.equal(saved.authorBrief, `Close on ${COMPOSED}.`);
  const fact = saved.facts[0]!;
  assert.equal(fact.name, COMPOSED);
  assert.equal(fact.tag, COMPOSED);
  assert.deepEqual(fact.keys, [COMPOSED, `/${COMPOSED}'s/i`]);
  assert.equal(firstFactText(fact), `${COMPOSED} keeps the lamp.`);
  const state = fact.states.at(-1)!;
  assert.equal("text" in state ? state.text : null, `${COMPOSED} climbs the stair.`);
});

function send(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { ...API_PROTOCOL_HEADERS, "content-type": "application/json" },
    body: JSON.stringify(body)
  };
}
