import { expect, test } from "bun:test";
import { createFailureEnvelope } from "../../shared/failure-envelope.js";
import { demoAppSource } from "../src/demo.js";
import { WorkerApiError } from "../src/worker-error.js";
import { storyApiFromWorkerTransport } from "../../client/worker-story-api.js";

test("catalog summaries cannot regress a newer held Q revision", async () => {
  const source = demoAppSource();
  const payload = {
    ...structuredClone(source.payload),
    id: "versioned-story",
    aggregateVersion: {
      kind: "v6" as const,
      revision: "00000000000000000005" as const
    }
  };
  const summary = {
    ...structuredClone(source.stories[0]!),
    id: payload.id,
    aggregateVersion: {
      kind: "v6" as const,
      revision: "00000000000000000004" as const
    }
  };
  let expectedVersion: unknown;
  const api = storyApiFromWorkerTransport({
    call: async (method: string, _input: unknown, options?: {
      expectedAggregateVersion?: unknown;
    }) => {
      if (method === "loadStory") return payload;
      if (method === "listStoriesPage") {
        return {
          scanId: "0".repeat(32),
          items: [summary],
          cursor: null,
          done: true
        };
      }
      if (method === "renameStory") {
        expectedVersion = options?.expectedAggregateVersion;
        return payload;
      }
      throw new Error(`Unexpected method: ${method}`);
    }
  } as never);

  await api.loadStory(payload.id);
  await api.listStories();
  await api.renameStory(payload.id, "Renamed");
  expect(expectedVersion).toEqual(payload.aggregateVersion);
});

test("a provider failure keeps the held Q revision", async () => {
  const source = demoAppSource();
  let providerFailed = false;
  let storyLoads = 0;
  let renameVersion: unknown;
  const payload = (revision: string) => ({
    ...structuredClone(source.payload),
    id: "versioned-story",
    aggregateVersion: {
      kind: "v6" as const,
      revision
    }
  });
  const api = storyApiFromWorkerTransport({
    call: async (method: string, _input: unknown, options?: {
      expectedAggregateVersion?: unknown;
    }) => {
      if (method === "loadStory") {
        storyLoads += 1;
        return payload(providerFailed
          ? "00000000000000000002"
          : "00000000000000000001");
      }
      if (method === "autonameStory") {
        providerFailed = true;
        throw new WorkerApiError(createFailureEnvelope({
          code: "provider_failure",
          message: "Model request failed.",
          status: 502
        }));
      }
      if (method === "renameStory") {
        renameVersion = options?.expectedAggregateVersion;
        return payload("00000000000000000003");
      }
      throw new Error(`Unexpected method: ${method}`);
    }
  } as never);

  await api.loadStory("versioned-story");
  let providerError: unknown;
  try {
    await api.autonameStory("versioned-story");
  } catch (error) {
    providerError = error;
  }
  expect(providerError instanceof WorkerApiError).toBeTrue();
  await api.renameStory("versioned-story", "Renamed");

  expect(storyLoads).toBe(2);
  expect(renameVersion).toEqual({
    kind: "v6",
    revision: "00000000000000000001"
  });
});

test("deleted unknown outcomes use status revision and retire their archive", async () => {
  const dismissed: string[] = [];
  let acknowledgedProviderMutationId: unknown;
  let acknowledgementVersion: unknown;
  const providerRecovery = {
    kind: "target" as const,
    providerMutationId:
      "m1.1767225600001.1123456789abcdef0123456789abcdef"
  };
  const recoveryVersions: unknown[] = [];
  const warningMutationId = "m1.1767225600000.0123456789abcdef0123456789abcdef";
  const api = storyApiFromWorkerTransport({
    call: async (method: string, input: unknown, options?: {
      expectedAggregateVersion?: unknown;
    }) => {
      if (method === "getUnknownOutcomeStatus") {
        recoveryVersions.push(
          (input as { providerRecovery?: unknown })
            .providerRecovery
        );
        return {
          state: "pending",
          deleted: true,
          aggregateVersion: {
            kind: "v6",
            revision: "00000000000000000007"
          }
        };
      }
      if (method === "acknowledgeUnknownOutcomes") {
        recoveryVersions.push(
          (input as { providerRecovery?: unknown })
            .providerRecovery
        );
        acknowledgedProviderMutationId =
          (input as { originalProviderMutationId: unknown })
            .originalProviderMutationId;
        acknowledgementVersion = options?.expectedAggregateVersion;
        return null;
      }
      throw new Error(`Unexpected method: ${method}`);
    },
    dismissArchivedMutation: async (id: string) => { dismissed.push(id); }
  } as never);

  expect(await api.acknowledgeUnknownOutcomes(
    "deleted-story",
    warningMutationId,
    providerRecovery
  ))
    .toBe(null);
  expect(acknowledgedProviderMutationId).toBe(
    warningMutationId
  );
  expect(acknowledgementVersion).toEqual({
    kind: "v6",
    revision: "00000000000000000007"
  });
  expect(recoveryVersions).toEqual([
    providerRecovery,
    providerRecovery
  ]);
  expect(dismissed).toEqual([warningMutationId]);
});

test("restart reconciliation dismisses an already resolved archive without a second mutation", async () => {
  const dismissed: string[] = [];
  let mutations = 0;
  const mutationId = "m1.1767225600000.1123456789abcdef0123456789abcdef";
  const api = storyApiFromWorkerTransport({
    call: async (method: string) => {
      if (method === "getUnknownOutcomeStatus") {
        return { state: "resolved", deleted: true };
      }
      if (method === "acknowledgeUnknownOutcomes") mutations += 1;
      throw new Error(`Unexpected method: ${method}`);
    },
    dismissArchivedMutation: async (id: string) => { dismissed.push(id); }
  } as never);

  expect(await api.acknowledgeUnknownOutcomes("deleted-story", mutationId))
    .toBe(null);
  expect(mutations).toBe(0);
  expect(dismissed).toEqual([mutationId]);
});

test("archive cleanup failure cannot replace a committed acknowledgement", async () => {
  const source = demoAppSource();
  const payload = {
    ...structuredClone(source.payload),
    id: "recovered-story",
    aggregateVersion: {
      kind: "v6" as const,
      revision: "00000000000000000008" as const
    }
  };
  const mutationId =
    "m1.1767225600000.2123456789abcdef0123456789abcdef";
  const api = storyApiFromWorkerTransport({
    call: async (method: string) => {
      if (method === "getUnknownOutcomeStatus") {
        return {
          state: "pending",
          deleted: false,
          aggregateVersion: {
            kind: "v6",
            revision: "00000000000000000007"
          }
        };
      }
      if (method === "acknowledgeUnknownOutcomes") return payload;
      throw new Error(`Unexpected method: ${method}`);
    },
    dismissArchivedMutation: async () => {
      throw new Error("Injected archive cleanup failure");
    }
  } as never);

  expect(await api.acknowledgeUnknownOutcomes(payload.id, mutationId))
    .toEqual(payload);
});

test("chapter removal sends the bounded preview fingerprint and exact version", async () => {
  const calls: Array<{
    method: string;
    input: unknown;
    expectedAggregateVersion?: unknown;
  }> = [];
  const version = {
    kind: "v6" as const,
    revision: "00000000000000000009"
  };
  const removed = {
    break: {
      id: "break",
      parentPartId: "part",
      title: "Chapter",
      createdAt: "2026-01-01T00:00:00.000Z"
    },
    summaries: []
  };
  const payload = {
    ...structuredClone(demoAppSource().payload),
    id: "story",
    aggregateVersion: version
  };
  const api = storyApiFromWorkerTransport({
    call: async (
      method: string,
      input: unknown,
      options?: { expectedAggregateVersion?: unknown }
    ) => {
      calls.push({
        method,
        input,
        expectedAggregateVersion: options?.expectedAggregateVersion
      });
      if (method === "loadStory") return payload;
      if (method === "previewChapterBreakRemoval") {
        return {
          removedFingerprint: "a".repeat(64),
          aggregateVersion: version
        };
      }
      if (method === "removeChapterBreak") {
        return { payload, removed };
      }
      throw new Error(`Unexpected method: ${method}`);
    }
  } as never);

  expect(await api.removeChapterBreak("story", "break"))
    .toEqual({ payload, removed });
  expect(calls[0]).toEqual({
    method: "loadStory",
    input: { id: "story" }
  });
  expect(calls[1]).toEqual({
    method: "previewChapterBreakRemoval",
    input: { storyId: "story", breakId: "break" },
    expectedAggregateVersion: version
  });
  expect(calls[2]).toEqual({
    method: "removeChapterBreak",
    input: {
      storyId: "story",
      breakId: "break",
      removedFingerprint: "a".repeat(64)
    },
    expectedAggregateVersion: version
  });
});
