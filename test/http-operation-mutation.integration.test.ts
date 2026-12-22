import assert from "node:assert/strict";
import { rm, mkdtemp } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  MUTATION_INPUT_PROTOCOL_VERSION,
  PRE_ADVISORS_WORKER_PROTOCOL_VERSION,
  PRE_TAKE_MERGE_WORKER_PROTOCOL_VERSION,
  PRE_ASIDE_REPROMPT_WORKER_PROTOCOL_VERSION,
  PRE_ASIDE_WORKER_PROTOCOL_VERSION,
  PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION,
  PRE_FACT_STATE_PROPOSALS_WORKER_PROTOCOL_VERSION,
  PRE_EXPLICIT_RETAKE_WORKER_PROTOCOL_VERSION,
  PRE_FACT_STATES_WORKER_PROTOCOL_VERSION,
  PRE_SETTINGS_SCHEMA5_WORKER_PROTOCOL_VERSION
} from "../shared/worker-protocol.js";
import { createDurableMutationId } from "../shared/durable-mutation-id.js";
import { StoryService } from "../server/story-service.js";
import { mutationFingerprint } from "../server/mutation-receipts.js";
import {
  executeWorkerMutation,
  parseWorkerMutation
} from "../server/worker-mutations.js";
import { runHttpOperationMutation } from "../server/http-operation-mutation.js";
import { storyIdForMutation } from "../server/story-identity.js";

test("HTTP retries receipts retained across worker protocol bumps", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-http-protocol-replay-"));
  const dataDir = path.join(root, "project");
  const service = StoryService.withoutDiagnostics({
    dataDir,
    asideActivation: true
  });
  await service.init();
  t.after(async () => {
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  });

  const signal = new AbortController().signal;
  const legacyCases = [
    [PRE_ASIDE_WORKER_PROTOCOL_VERSION, "Retained before Aside"],
    [PRE_SETTINGS_SCHEMA5_WORKER_PROTOCOL_VERSION, "Retained before Settings schema 5"],
    [PRE_ASIDE_REPROMPT_WORKER_PROTOCOL_VERSION, "Retained before Reprompt"],
    [PRE_FACT_STATES_WORKER_PROTOCOL_VERSION, "Retained before Fact States"],
    [PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION, "Retained before Fact consistency"],
    [PRE_FACT_STATE_PROPOSALS_WORKER_PROTOCOL_VERSION, "Retained before Fact State proposals"],
    [PRE_ADVISORS_WORKER_PROTOCOL_VERSION, "Retained before advisor suggestions"],
    [PRE_TAKE_MERGE_WORKER_PROTOCOL_VERSION, "Retained before take merge"],
    [PRE_EXPLICIT_RETAKE_WORKER_PROTOCOL_VERSION, "Retained before explicit Retake"]
  ] as const;
  for (const [legacyProtocol, title] of legacyCases) {
    const mutationId = createDurableMutationId();
    const input = { title };
    const parsed = parseWorkerMutation("createStory", input, legacyProtocol);
    await service.runMutation(
      mutationId,
      "createStory",
      input,
      async (plan) => {
        const storyId = storyIdForMutation(mutationId);
        return await executeWorkerMutation(
          service,
          parsed,
          plan,
          {
            onDelta: () => {},
            onReasoning: () => {},
            signal,
            storyMutationRequest: {
              transportOperationId: "retained-http-request",
              mutationId,
              fingerprint: mutationFingerprint("createStory", input, legacyProtocol),
              scope: `story:${storyId}`,
              expectedAggregateVersion: { kind: "absent" }
            }
          }
        );
      },
      legacyProtocol,
      () => undefined
    );

    const retained = await service.inspectMutationReceipt(mutationId, "createStory");
    assert.equal(
      retained !== null && "protocolVersion" in retained
        ? retained.protocolVersion
        : null,
      legacyProtocol
    );

    const replayed = await runHttpOperationMutation(
      service,
      mutationId,
      "createStory",
      input,
      signal,
      "current-http-retry",
      { kind: "absent" }
    );
    assert.equal(replayed.id, storyIdForMutation(mutationId));
  }
  assert.equal((await service.listStories()).length, legacyCases.length);

  const freshMutationId = createDurableMutationId();
  const fresh = await runHttpOperationMutation(
    service,
    freshMutationId,
    "createStory",
    { title: "Created on protocol 11" },
    signal,
    "current-http-fresh",
    { kind: "absent" }
  );
  const freshReceipt = await service.inspectMutationReceipt(freshMutationId, "createStory");
  assert.equal(
    freshReceipt !== null && "protocolVersion" in freshReceipt
      ? freshReceipt.protocolVersion
      : null,
    MUTATION_INPUT_PROTOCOL_VERSION
  );

  const originalVersion = (await service.stories.loadVersioned(fresh.id)).aggregateVersion!;
  const nodeMutationId = createDurableMutationId();
  const write = () => runHttpOperationMutation(
    service, nodeMutationId, "createNode", { storyId: fresh.id, body: { parentId: null, text: "First." } },
    signal, "write-first", originalVersion
  );
  const original = await write();
  await service.createNode(fresh.id, { parentId: null, text: "Second." });
  const retried = await write();
  assert.equal(retried.createdNodeId, original.path[0]!.id);
  assert.notEqual(retried.createdNodeId, retried.path[0]!.id);

  const stopVersion = (await service.stories.loadVersioned(fresh.id)).aggregateVersion!;
  const stopId = createDurableMutationId();
  const stop = () => runHttpOperationMutation(
    service, stopId, "createNode",
    { storyId: fresh.id, body: { parentId: null, text: "Partial.", genId: "stopped" } },
    signal, "save-stopped", stopVersion
  );
  const stopped = await stop();
  const savedId = stopped.path[0]!.id;
  assert.equal(stopped.createdNodeId, savedId);
  await service.deleteNode(fresh.id, savedId, 1);
  const replay = await stop();
  assert.equal(replay.createdNodeId, savedId);
  assert.equal(replay.nodes.some(node => node.id === savedId), false);

  const asideMutationId = createDurableMutationId();
  const asideVersion = (await service.stories.loadVersioned(fresh.id)).aggregateVersion!;
  await runHttpOperationMutation(
    service,
    asideMutationId,
    "askAside",
    { storyId: fresh.id, question: "What matters here?" },
    signal,
    "current-http-aside",
    asideVersion
  );
  const asideReceipt = await service.inspectMutationReceipt(asideMutationId, "askAside");
  assert.equal(
    asideReceipt !== null && "protocolVersion" in asideReceipt
      ? asideReceipt.protocolVersion
      : null,
    MUTATION_INPUT_PROTOCOL_VERSION
  );
});

test("HTTP replays an edited Aside retake retained at protocol 14", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-http-retake-protocol-replay-"));
  const dataDir = path.join(root, "project");
  const service = StoryService.withoutDiagnostics({
    dataDir,
    asideActivation: true
  });
  await service.init();
  t.after(async () => {
    await service.dispose();
    await rm(root, { recursive: true, force: true });
  });

  const signal = new AbortController().signal;
  const story = await runHttpOperationMutation(
    service,
    createDurableMutationId(),
    "createStory",
    { title: "Retake protocol replay" },
    signal,
    "retake-http-create",
    { kind: "absent" }
  );
  const askVersion = (await service.stories.loadVersioned(story.id)).aggregateVersion!;
  await runHttpOperationMutation(
    service,
    createDurableMutationId(),
    "askAside",
    {
      storyId: story.id,
      question: "What matters?",
      anchor: null,
      sessionId: "protocol-14-retake"
    },
    signal,
    "retake-http-ask",
    askVersion
  );

  const retakeVersion = (await service.stories.loadVersioned(story.id)).aggregateVersion!;
  const retakeMutationId = createDurableMutationId();
  const retakeInput = {
    storyId: story.id,
    sessionId: "protocol-14-retake",
    turnIndex: 0,
    anchor: null,
    question: "What changed?"
  };
  const parsed = parseWorkerMutation(
    "retakeAside",
    retakeInput,
    PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION
  );
  await service.runMutation(
    retakeMutationId,
    "retakeAside",
    retakeInput,
    async (plan) => await executeWorkerMutation(
      service,
      parsed,
      plan,
      {
        onDelta: () => {},
        onReasoning: () => {},
        signal,
        storyMutationRequest: {
          transportOperationId: "retake-http-old-request",
          mutationId: retakeMutationId,
          fingerprint: mutationFingerprint(
            "retakeAside",
            retakeInput,
            PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION
          ),
          scope: `story:${story.id}`,
          expectedAggregateVersion: retakeVersion
        }
      }
    ),
    PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION,
    () => undefined
  );
  const retained = await service.inspectMutationReceipt(retakeMutationId, "retakeAside");
  assert.equal(
    retained !== null && "protocolVersion" in retained
      ? retained.protocolVersion
      : null,
    PRE_FACT_CONSISTENCY_WORKER_PROTOCOL_VERSION
  );

  const replayed = await runHttpOperationMutation(
    service,
    retakeMutationId,
    "retakeAside",
    retakeInput,
    signal,
    "retake-http-current-retry",
    retakeVersion
  );
  assert.equal(replayed?.id, "protocol-14-retake");
  assert.equal(replayed?.turns[0]?.q, "What changed?");
});
