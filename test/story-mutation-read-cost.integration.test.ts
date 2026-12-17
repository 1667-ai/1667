import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { sha256, type ObjectHash } from "../server/story-format.js";
import { StoryObjectStore } from "../server/story-objects.js";
import { StoryService } from "../server/story-service.js";
import { firstFactText } from "../shared/fact-state.js";
import type { StoryPayload } from "../shared/types.js";

/**
 * Cost contract for story commands on a long active line.
 *
 * Each command opens one aggregate session. Before the session kept the
 * text that an earlier read of the story verified, every command read each
 * text object on the active line from disk again: two sealed object reads
 * for each part. A Fact command on a 16,834-part story with a 5,081-part
 * line took about 4 s that way.
 *
 * `StoryObjectStore#readObject` is the one place that reads an object body
 * from disk, so its call count is a direct measurement of that cost and
 * does not depend on machine load.
 */

const PARTS = 40;

type ObjectRead = { kind: string; hash: ObjectHash };

function countObjectReads(t: test.TestContext): ObjectRead[] {
  const reads: ObjectRead[] = [];
  const store = StoryObjectStore.prototype as unknown as {
    readObject(kind: string, hash: ObjectHash): Promise<Buffer>;
  };
  const original = store.readObject;
  t.mock.method(store, "readObject", async function (this: StoryObjectStore, kind: string, hash: ObjectHash) {
    reads.push({ kind, hash });
    return await original.call(this, kind, hash);
  });
  return reads;
}

function textReads(reads: readonly ObjectRead[]): ObjectRead[] {
  return reads.filter(({ kind }) => kind === "revisions" || kind === "chunks");
}

/** A revision object and its one chunk. A command reads at most the text
 * that the command before it wrote, because no read has verified it yet. */
const ONE_TEXT = 2;

async function readsAtMostOneText(
  reads: ObjectRead[],
  command: string,
  run: () => Promise<StoryPayload>
): Promise<StoryPayload> {
  reads.length = 0;
  const payload = await run();
  const count = textReads(reads).length;
  assert.ok(
    count <= ONE_TEXT,
    `${command} read ${count} text objects; the line has ${PARTS * 2}`
  );
  return payload;
}

async function writeLongLine(service: StoryService, title: string): Promise<StoryPayload> {
  let payload = await service.createStory(title);
  let parentId: string | null = null;
  for (let index = 0; index < PARTS; index += 1) {
    payload = await service.createNode(payload.id, {
      parentId,
      instruction: "",
      text: `Part ${index} of the ledger. The clerk counts coins by lamplight.`
    });
    parentId = payload.path.at(-1)!.id;
  }
  assert.equal(payload.path.length, PARTS);
  return payload;
}

test("Fact commands on a long line do not read the line's text from disk again", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "1667-mutation-read-cost-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let service = StoryService.withoutDiagnostics({ dataDir });
  await service.init();
  let disposed = false;
  t.after(async () => { if (!disposed) await service.dispose(); });

  const written = await writeLongLine(service, "The long ledger");
  const anchorId = written.path[PARTS / 2]!.id;
  const reads = countObjectReads(t);

  let payload = await readsAtMostOneText(reads, "createFact", () => service.createFact(written.id, {
    name: "The ledger",
    text: "The ledger is bound in green leather.",
    keys: ["ledger"]
  }));
  const factId = payload.facts[0]!.id;
  payload = await readsAtMostOneText(reads, "createFactState", () => service.createFactState(written.id, factId, {
    text: "The ledger is burned at the edges.",
    anchorPartId: anchorId
  }));
  payload = await readsAtMostOneText(reads, "patchFact", () =>
    service.patchFact(written.id, factId, { name: "The green ledger" }));
  const second = await readsAtMostOneText(reads, "createFact", () =>
    service.createFact(written.id, { text: "The clerk never sleeps." }));
  payload = await readsAtMostOneText(reads, "deleteFact", () =>
    service.deleteFact(written.id, second.facts.at(-1)!.id));

  // Positive control: a new process has no verified text yet, so its first
  // load reads each part from disk. This proves that the spy sees real
  // reads, and the reload proves that no command lost or changed a body.
  await service.dispose();
  disposed = true;
  reads.length = 0;
  service = StoryService.withoutDiagnostics({ dataDir });
  await service.init();
  disposed = false;
  const reloaded = await service.loadStory(written.id);
  assert.ok(
    textReads(reads).length >= PARTS * 2,
    `a cold load read ${textReads(reads).length} text objects for ${PARTS} parts`
  );
  assert.deepEqual(
    reloaded.path.map((node) => node.text),
    written.path.map((node) => node.text)
  );
  assert.deepEqual(reloaded.facts, payload.facts);
  assert.equal(reloaded.facts[0]!.name, "The green ledger");
  assert.equal(firstFactText(reloaded.facts[0]!), "The ledger is bound in green leather.");
  assert.deepEqual(
    reloaded.facts[0]!.states.map((state) => state.anchorPartId ?? null),
    [null, anchorId]
  );
});

test("a command after a text edit and a line switch keeps every part's text", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "1667-mutation-read-cost-edit-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let service = StoryService.withoutDiagnostics({ dataDir });
  await service.init();
  let disposed = false;
  t.after(async () => { if (!disposed) await service.dispose(); });

  const written = await writeLongLine(service, "Edits and branches");
  const forkParent = written.path[PARTS - 5]!;
  const edited = written.path[3]!;

  // The edit replaces one part's text object. A branch from an earlier part
  // moves the active line onto text that no earlier command of this process
  // read. Each later command must read the new objects and keep the rest.
  const correction = "Part 3, corrected. The clerk recounts the coins.";
  let payload = await service.editNode(written.id, edited.id, {
    text: correction,
    expectedTextHash: sha256(edited.text)
  });
  payload = await service.createNode(written.id, {
    parentId: forkParent.id,
    instruction: "",
    text: "A branch: the clerk leaves the ledger open."
  });
  const branchLeaf = payload.path.at(-1)!;
  payload = await service.switchLine(written.id, written.path.at(-1)!.id);
  payload = await service.createFact(written.id, { text: "The lamp smokes." });
  payload = await service.switchLine(written.id, branchLeaf.id);
  payload = await service.createFact(written.id, { text: "The door is open." });
  // The edited text again, so a body that left the line returns to it.
  payload = await service.editNode(written.id, edited.id, {
    text: edited.text,
    expectedTextHash: sha256(correction)
  });

  await service.dispose();
  disposed = true;
  service = StoryService.withoutDiagnostics({ dataDir });
  await service.init();
  disposed = false;
  const reloaded = await service.loadStory(written.id);
  assert.deepEqual(reloaded.path.map((node) => node.text), payload.path.map((node) => node.text));
  assert.deepEqual(
    reloaded.path.map((node) => node.text),
    [
      ...written.path.slice(0, PARTS - 4).map((node) => node.text),
      "A branch: the clerk leaves the ledger open."
    ]
  );
  assert.deepEqual(reloaded.facts.map(firstFactText), ["The lamp smokes.", "The door is open."]);
  await service.switchLine(written.id, written.path.at(-1)!.id);
  const original = await service.loadStory(written.id);
  assert.deepEqual(original.path.map((node) => node.text), written.path.map((node) => node.text));
});
