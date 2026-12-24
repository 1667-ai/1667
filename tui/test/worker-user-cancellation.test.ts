import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  sameWorkerOperationId,
  WORKER_CANCEL_PERSISTENCE_TIMEOUT_MS,
  type MainToWorkerMessage,
  type WorkerOperationId
} from "../../shared/worker-protocol.js";
import { MutationOutbox } from "../../server/mutation-outbox.js";
import {
  platformPerformanceBudget
} from "../../test/performance-budget.js";
import { BackendRestartRequiredError } from "../src/worker-api.js";
import { WorkerTransport } from "../../host/worker-transport.js";
import { FakeWorker, waitForRequest } from "./fixtures/fake-worker.js";

// The publication deadline is armed the moment publication starts, so any test
// work that has to happen before cancellation is racing it. Tests on the
// in-memory outboxes below can hold that window near zero because their enqueue
// is a no-op, and they pick single-digit grace values accordingly.
//
// The tests that use this write the outbox to a temp directory for real, because
// their assertions read that directory back through another transport. A
// loaded CI runner can take more than the in-memory grace to land the write.
// Keep the product grace below Bun's five-second default test timeout. Give the
// observer separate scheduler headroom without changing product behavior.
const FILE_BACKED_GRACE_MS = 2_000;
const FILE_BACKED_CONTROL_WAIT_MS =
  FILE_BACKED_GRACE_MS + platformPerformanceBudget(500);
const FILE_BACKED_TEST_TIMEOUT_MS =
  FILE_BACKED_GRACE_MS
  + FILE_BACKED_CONTROL_WAIT_MS
  + platformPerformanceBudget(2_000);

test("caller cancellation hard-fences a mutation when status stops responding", async () => {
  const worker = new FakeWorker();
  const outbox = new RecordingCancellationOutbox();
  const transport = await startTransport(worker, outbox, 20);
  const cancel = new AbortController();
  const mutationError = rejection(transport.call(
    "createStory",
    { title: "hung cancellation" },
    { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
  ));
  const request = await waitForRequest(worker, "createStory");

  cancel.abort();
  await outbox.cancelled;
  expect(await waitForControlMessage(worker, "cancel", request.id)).toMatchObject({
    reason: "user"
  });
  await waitForControlMessage(worker, "status", request.id);
  expect(await mutationError).toMatchObject({ code: "backend_restart_required" });
  expect((await transport.failure).message).toContain(
    "stopped responding after cancellation"
  );
  expect(worker.terminateCalls).toBe(1);
  await expectRestartRequiredDisposal(transport);
});

test("a responsive canceled generation stays online past cancellation grace", async () => {
  const worker = new FakeWorker(true);
  const outbox = new RecordingCancellationOutbox();
  const cancelGraceMs = 20;
  const transport = await startTransport(worker, outbox, cancelGraceMs);
  const cancel = new AbortController();
  const outcome = transport.call(
    "continueStory",
    {
      storyId: "story",
      instruction: "Try again quickly.",
      genId: "responsive-stop",
      target: {}
    },
    { signal: cancel.signal }
  );
  const request = await waitForRequest(worker, "continueStory");

  cancel.abort();
  await outbox.cancelled;
  await waitForControlMessage(worker, "cancel", request.id);
  await waitForControlMessageCount(worker, "status", request.id, 1);
  worker.message({
    type: "operation",
    id: request.id,
    state: "running",
    terminal: false
  });
  await waitForControlMessageCount(worker, "status", request.id, 2);
  worker.message({
    type: "operation",
    id: request.id,
    state: "running",
    terminal: false
  });

  let failed = false;
  void transport.failure.then(() => { failed = true; });
  expect(failed).toBeFalse();
  expect(worker.terminateCalls).toBe(0);

  worker.message({ type: "complete", id: request.id, value: null });
  expect(await outcome).toBe(null);
  await transport.dispose();
});

test("the default cancellation grace lets a slow generation unwind past two seconds", async () => {
  const worker = new FakeWorker(true);
  const outbox = new RecordingCancellationOutbox();
  const transport = new WorkerTransport({
    worker,
    readyTimeoutMs: 100
  }, outbox);
  await transport.start();
  const cancel = new AbortController();
  const outcome = transport.call(
    "continueStory",
    {
      storyId: "story",
      instruction: "Continue.",
      genId: "slow-stop",
      target: {}
    },
    { signal: cancel.signal }
  ).then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  const request = await waitForRequest(worker, "continueStory");

  cancel.abort();
  await outbox.cancelled;
  await waitForControlMessage(worker, "cancel", request.id);
  await new Promise((resolve) => setTimeout(resolve, 2_250));

  expect(worker.terminateCalls).toBe(0);
  worker.message({
    type: "complete",
    id: request.id,
    value: null
  });
  expect(await outcome).toEqual({ value: null });
  await transport.dispose();
}, 10_000);

test("the default durable-cancellation fence stays at two seconds", async () => {
  const worker = new FakeWorker(true);
  const outbox = new HangingCancellationOutbox();
  const transport = new WorkerTransport({
    worker,
    readyTimeoutMs: 100
  }, outbox);
  await transport.start();
  const cancel = new AbortController();
  const mutationError = rejection(transport.call(
    "continueStory",
    {
      storyId: "story",
      instruction: "Continue.",
      genId: "stalled-stop",
      target: {}
    },
    { signal: cancel.signal }
  ));
  await waitForRequest(worker, "continueStory");

  cancel.abort();
  await outbox.cancelStarted;
  const failure = await transport.failure;

  expect(failure.message).toContain(
    `cancellation was not durably recorded within ${WORKER_CANCEL_PERSISTENCE_TIMEOUT_MS} ms`
  );
  expect(worker.messages.some((message) => message.type === "cancel")).toBeFalse();
  expect(worker.terminateCalls).toBe(1);
  outbox.finishCancel();
  expect(await mutationError).toBe(failure);
  await expectRestartRequiredDisposal(transport);
}, 10_000);

test("stalled durable cancellation hard-fences disposal", async () => {
  const worker = new FakeWorker();
  const outbox = new HangingCancellationOutbox();
  const transport = await startTransport(worker, outbox, 20);
  const cancel = new AbortController();
  const mutationError = rejection(transport.call(
    "createStory",
    { title: "stalled cancellation" },
    { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
  ));
  await waitForRequest(worker, "createStory");

  cancel.abort();
  await outbox.cancelStarted;
  const disposalError = rejection(transport.dispose());
  const failure = await transport.failure;
  expect(failure).toMatchObject({ code: "backend_restart_required" });
  expect(failure.message).toContain("cancellation was not durably recorded");
  expect(worker.messages.some((message) => message.type === "cancel")).toBeFalse();
  expect(worker.terminateCalls).toBe(1);
  expect(await disposalError).toBe(failure);

  outbox.finishCancel();
  expect(await mutationError).toBe(failure);
});

test("terminal ownership does not clear a stalled durable-cancellation fence", async () => {
  const worker = new FakeWorker();
  const outbox = new HangingCancellationOutbox();
  const transport = await startTransport(worker, outbox, 5);
  const cancel = new AbortController();
  const mutationError = rejection(transport.call(
    "createStory",
    { title: "terminal behind stalled cancellation" },
    { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
  ));
  const request = await waitForRequest(worker, "createStory");

  cancel.abort();
  await outbox.cancelStarted;
  worker.message({ type: "result", id: request.id, value: { id: "story" } });

  const failure = await transport.failure;
  expect(failure).toMatchObject({ code: "backend_restart_required" });
  expect(failure.message).toContain("cancellation was not durably recorded");
  expect(worker.terminateCalls).toBe(1);
  outbox.finishCancel();
  expect(await mutationError).toBe(failure);
  await expectRestartRequiredDisposal(transport);
});

test("terminal ownership prevents cancellation delivery and a false fence", async () => {
  const worker = new FakeWorker(true);
  const outbox = new TerminalRaceOutbox();
  const transport = await startTransport(worker, outbox, 50);
  const cancel = new AbortController();
  const mutationOutcome = transport.call(
    "createStory",
    { title: "terminal cancellation race" },
    { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
  ).then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  const request = await waitForRequest(worker, "createStory");

  cancel.abort();
  await outbox.cancelStarted;
  worker.message({ type: "result", id: request.id, value: { id: "story" } });
  outbox.finishCancel();
  await outbox.removeStarted;
  await new Promise((resolve) => setTimeout(resolve, 75));

  expect(worker.messages.some((message) => message.type === "cancel")).toBeFalse();
  expect(worker.terminateCalls).toBe(0);
  outbox.finishRemove();
  expect(await mutationOutcome).toEqual({ value: { id: "story" } });
  expect(hasControlMessage(worker, "terminalAck", request.id)).toBeTrue();
  await transport.dispose();
});

test("failed user-cancellation delivery hard-fences", async () => {
  const worker = new UserCancelThrowingWorker();
  const outbox = new RecordingCancellationOutbox();
  const transport = await startTransport(worker, outbox, 20);
  const cancel = new AbortController();
  const mutationError = rejection(transport.call(
    "createStory",
    { title: "failed cancellation delivery" },
    { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
  ));
  await waitForRequest(worker, "createStory");

  cancel.abort();
  await outbox.cancelled;
  const failure = await transport.failure;
  expect(failure).toMatchObject({ code: "backend_restart_required" });
  expect(failure.message).toContain("cancellation could not be sent");
  expect(worker.terminateCalls).toBe(1);
  expect(await mutationError).toBe(failure);
  await expectRestartRequiredDisposal(transport);
});

test("abort during intent publication durably cancels before delivery", async () => {
  const worker = new FakeWorker(true);
  const outbox = new DeferredPublicationOutbox();
  const transport = await startTransport(worker, outbox, 50);
  const cancel = new AbortController();
  const mutation = transport.call(
    "createStory",
    { title: "cancel during publication" },
    { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
  );

  await outbox.publicationStarted;
  cancel.abort();
  outbox.finishPublication();
  await outbox.cancelled;

  expect(await mutation).toBe(null);
  expect(worker.messages.some((message) => message.type === "request")).toBeFalse();
  expect(worker.terminateCalls).toBe(0);
  await transport.dispose();
});

test("stalled intent publication cannot defeat caller cancellation", async () => {
  const worker = new FakeWorker();
  const outbox = new DeferredPublicationOutbox();
  const transport = await startTransport(worker, outbox, 5);
  const cancel = new AbortController();
  const mutation = transport.call(
    "createStory",
    { title: "stalled publication" },
    { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
  );

  await outbox.publicationStarted;
  cancel.abort();
  await outbox.cancelled;
  expect(await mutation).toBe(null);
  const failure = await transport.failure;
  expect(failure).toMatchObject({ code: "backend_restart_required" });
  expect(failure.message).toContain("publication did not settle");
  expect(worker.terminateCalls).toBe(1);

  outbox.finishPublication();
  await expectRestartRequiredDisposal(transport);
});

test("signal-less stalled intent publication hard-fences disposal", async () => {
  const worker = new FakeWorker();
  const outbox = new DeferredPublicationOutbox();
  const transport = await startTransport(worker, outbox, 5);
  const mutationError = rejection(transport.call(
    "createStory",
    { title: "stalled publication without abort" },
    { expectedAggregateVersion: { kind: "absent" } }
  ));

  await outbox.publicationStarted;
  const disposalError = rejection(transport.dispose());
  const failure = await transport.failure;
  expect(failure).toMatchObject({ code: "backend_restart_required" });
  expect(failure.message).toContain("publication did not settle");
  expect(await mutationError).toBe(failure);
  expect(await disposalError).toBe(failure);
  expect(worker.terminateCalls).toBe(1);
  outbox.finishPublication();
});

test("a durable cancellation marker prevents replay after publication stalls", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "1667-worker-publication-fence-"));
  try {
    const outbox = new CommittedHangingPublicationOutbox(dir);
    await outbox.init();
    const worker = new FakeWorker();
    const transport = await startTransport(worker, outbox, FILE_BACKED_GRACE_MS);
    const cancel = new AbortController();
    const mutation = transport.call(
      "createStory",
      { title: "never replay after cancellation" },
      { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
    );

    await outbox.committed;
    cancel.abort();
    expect(await mutation).toBe(null);
    const [mutationId] = await outbox.listCancellationMarkers();
    expect(typeof mutationId).toBe("string");
    const failure = await transport.failure;
    expect(failure).toMatchObject({ code: "backend_restart_required" });

    const replacementWorker = new FakeWorker(true);
    const replacement = await startTransport(
      replacementWorker,
      new MutationOutbox(dir),
      50
    );
    expect(replacementWorker.messages.some((message) => message.type === "request")).toBeFalse();
    expect(await new MutationOutbox(dir).list()).toEqual([]);
    expect(await new MutationOutbox(dir).listCancellationMarkers()).toEqual([]);
    await replacement.dispose();

    outbox.finishPublication();
    await expectRestartRequiredDisposal(transport);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("live cancellation bypasses another mutation's stalled publication", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "1667-worker-cancel-queue-"));
  try {
    const outbox = new CommittedHangingPublicationOutbox(dir, 2);
    await outbox.init();
    const worker = new FakeWorker();
    const transport = await startTransport(worker, outbox, FILE_BACKED_GRACE_MS);
    const cancel = new AbortController();
    const firstError = rejection(transport.call(
      "createStory",
      { title: "cancel while another publication stalls" },
      { signal: cancel.signal, expectedAggregateVersion: { kind: "absent" } }
    ));
    const firstRequest = await waitForRequest(
      worker,
      "createStory",
      platformPerformanceBudget(1_000)
    );
    const firstMutationId = firstRequest.mutationId;
    if (firstMutationId === undefined) throw new Error("createStory request omitted its mutation ID");
    const secondError = rejection(transport.call(
      "createStory",
      { title: "stalled second publication" },
      { expectedAggregateVersion: { kind: "absent" } }
    ));

    await outbox.committed;
    cancel.abort();
    await waitForControlMessage(
      worker,
      "cancel",
      firstRequest.id,
      FILE_BACKED_CONTROL_WAIT_MS
    );
    expect(await outbox.listCancellationMarkers()).toContain(firstMutationId);
    const secondMutationId = (await outbox.list())
      .find((record) => record.mutationId !== firstMutationId)?.mutationId;
    expect(typeof secondMutationId).toBe("string");

    const failure = await transport.failure;
    expect(failure.message).toContain("publication did not settle");
    expect(await firstError).toBe(failure);
    expect(await secondError).toBe(failure);

    const replacementWorker = new FakeWorker(true);
    const replacement = await startTransport(
      replacementWorker,
      new MutationOutbox(dir),
      200
    );
    const replay = await waitForRequest(
      replacementWorker,
      "createStory",
      platformPerformanceBudget(1_000)
    );
    expect(replay.mutationId).toBe(secondMutationId);
    expect(replacementWorker.messages.some((message) =>
      message.type === "request" && message.mutationId === firstMutationId
    )).toBeFalse();
    await replacement.dispose();

    outbox.finishPublication();
    await expectRestartRequiredDisposal(transport);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, FILE_BACKED_TEST_TIMEOUT_MS);

test("local durability mutations cancel without any durable outbox transition", async () => {
  const worker = new FakeWorker(true);
  const outbox = new ForbiddenTransitionOutbox();
  const transport = await startTransport(worker, outbox, 50);
  const cancel = new AbortController();
  const outcome = transport.call(
    "switchLine",
    { storyId: "story", nodeId: "node" },
    {
      signal: cancel.signal,
      expectedAggregateVersion: { kind: "v6", revision: "00000000000000000001" }
    }
  );
  const request = await waitForRequest(worker, "switchLine");
  expect(typeof request.mutationId).toBe("string");
  cancel.abort();
  expect(await waitForControlMessage(worker, "cancel", request.id)).toMatchObject({
    reason: "user"
  });
  worker.message({ type: "result", id: request.id, value: { id: "story" } });
  expect(await outcome).toEqual({ id: "story" });
  expect(outbox.transitions).toEqual([]);
  await transport.dispose();
});

test("caller cancellation of a non-mutating read retires locally, never fences the backend, and leaves a concurrent mutation running", async () => {
  const worker = new FakeWorker(true);
  const outbox = new RecordingCancellationOutbox();
  const cancelGraceMs = 20;
  const transport = await startTransport(worker, outbox, cancelGraceMs);
  const cancel = new AbortController();

  // The worker never answers this call at all: no delta, no result, no
  // error. The policy under test is that a cancelled read needs no terminal
  // evidence to retire safely.
  const readOutcome = transport.call(
    "countPromptTokens",
    { messages: [] },
    { signal: cancel.signal }
  );
  const readRequest = await waitForRequest(worker, "countPromptTokens");

  // A mutation runs at the same time. Cancelling the unrelated read must
  // never reach it.
  const continueOutcome = transport.call("continueStory", {
    storyId: "story-1",
    instruction: "keep going",
    genId: "gen-1",
    target: {}
  });
  const continueRequest = await waitForRequest(worker, "continueStory");

  cancel.abort();
  expect(await waitForControlMessage(worker, "cancel", readRequest.id)).toMatchObject({
    reason: "user"
  });
  expect(await readOutcome).toBe(null);

  let failed = false;
  void transport.failure.then(() => { failed = true; });
  await new Promise((resolve) =>
    setTimeout(resolve, cancelGraceMs + platformPerformanceBudget(200))
  );
  expect(failed).toBeFalse();
  expect(worker.terminateCalls).toBe(0);

  worker.message({
    type: "result",
    id: continueRequest.id,
    value: { payload: null, droppedFacts: [] }
  });
  expect(await continueOutcome).toEqual({ payload: null, droppedFacts: [] });

  await transport.dispose();
});

async function startTransport(
  worker: FakeWorker,
  outbox: MutationOutbox,
  cancelGraceMs: number
): Promise<WorkerTransport> {
  const transport = new WorkerTransport({
    worker,
    readyTimeoutMs: 100,
    cancelGraceMs
  }, outbox);
  await transport.start();
  return transport;
}

/** Fails the test if any durable outbox transition is attempted. */
class ForbiddenTransitionOutbox extends MutationOutbox {
  readonly transitions: string[] = [];

  constructor() { super("unused-forbidden-transition-outbox"); }
  override async enqueue(): Promise<void> { this.transitions.push("enqueue"); }
  override async cancel(): Promise<void> { this.transitions.push("cancel"); }
  override async remove(): Promise<void> { this.transitions.push("remove"); }
  override async list(): Promise<[]> { return []; }
  override async listArchived(): Promise<[]> { return []; }
}

class RecordingCancellationOutbox extends MutationOutbox {
  private markCancelled!: () => void;
  readonly cancelled = new Promise<void>((resolve) => { this.markCancelled = resolve; });

  constructor() { super("unused-recording-cancellation-outbox"); }
  override async enqueue(): Promise<void> {}
  override async cancel(): Promise<void> { this.markCancelled(); }
  override async remove(): Promise<void> {}
  override async list(): Promise<[]> { return []; }
  override async listArchived(): Promise<[]> { return []; }
}

class HangingCancellationOutbox extends RecordingCancellationOutbox {
  private markCancelStarted!: () => void;
  readonly cancelStarted = new Promise<void>((resolve) => { this.markCancelStarted = resolve; });
  private finishCancellation!: () => void;
  private readonly cancellation = new Promise<void>((resolve) => {
    this.finishCancellation = resolve;
  });

  override async cancel(): Promise<void> {
    this.markCancelStarted();
    await this.cancellation;
  }

  finishCancel(): void { this.finishCancellation(); }
}

class DeferredPublicationOutbox extends RecordingCancellationOutbox {
  private markPublicationStarted!: () => void;
  readonly publicationStarted = new Promise<void>((resolve) => {
    this.markPublicationStarted = resolve;
  });
  private finish!: () => void;
  private readonly publication = new Promise<void>((resolve) => { this.finish = resolve; });

  override async enqueue(): Promise<void> {
    this.markPublicationStarted();
    await this.publication;
  }

  finishPublication(): void { this.finish(); }
}

class CommittedHangingPublicationOutbox extends MutationOutbox {
  private markCommitted!: () => void;
  readonly committed = new Promise<void>((resolve) => { this.markCommitted = resolve; });
  private finish!: () => void;
  private readonly publication = new Promise<void>((resolve) => { this.finish = resolve; });
  private enqueues = 0;

  constructor(dir: string, private readonly hangOnEnqueue = 1) {
    super(dir);
  }

  override async enqueue(...args: Parameters<MutationOutbox["enqueue"]>): Promise<void> {
    await super.enqueue(...args);
    this.enqueues += 1;
    if (this.enqueues !== this.hangOnEnqueue) return;
    this.markCommitted();
    await this.publication;
  }

  finishPublication(): void { this.finish(); }
}

class TerminalRaceOutbox extends HangingCancellationOutbox {
  private markRemoveStarted!: () => void;
  readonly removeStarted = new Promise<void>((resolve) => { this.markRemoveStarted = resolve; });
  private finishRemoval!: () => void;
  private readonly removal = new Promise<void>((resolve) => { this.finishRemoval = resolve; });

  override async remove(): Promise<void> {
    this.markRemoveStarted();
    await this.removal;
  }

  finishRemove(): void { this.finishRemoval(); }
}

class UserCancelThrowingWorker extends FakeWorker {
  override postMessage(message: MainToWorkerMessage): void {
    if (message.type === "cancel") throw new Error("cancel channel closed");
    super.postMessage(message);
  }
}

function hasControlMessage(
  worker: FakeWorker,
  type: "cancel" | "status" | "terminalAck",
  id: WorkerOperationId
): boolean {
  return worker.messages.some((message) =>
    message.type === type && sameWorkerOperationId(message.id, id)
  );
}

async function waitForControlMessage(
  worker: FakeWorker,
  type: "cancel" | "status" | "terminalAck",
  id: WorkerOperationId,
  timeoutMs = platformPerformanceBudget(500)
): Promise<MainToWorkerMessage> {
  const deadline = performance.now() + timeoutMs;
  do {
    const message = worker.messages.find((candidate) =>
      candidate.type === type && sameWorkerOperationId(candidate.id, id)
    );
    if (message !== undefined) return message;
    await new Promise((resolve) => setTimeout(resolve, 1));
  } while (performance.now() < deadline);
  throw new Error(`${type} control message was not sent`);
}

async function waitForControlMessageCount(
  worker: FakeWorker,
  type: "cancel" | "status" | "terminalAck",
  id: WorkerOperationId,
  count: number,
  timeoutMs = platformPerformanceBudget(500)
): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  do {
    const matches = worker.messages.filter((candidate) =>
      candidate.type === type && sameWorkerOperationId(candidate.id, id)
    );
    if (matches.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  } while (performance.now() < deadline);
  throw new Error(`${type} control message count did not reach ${count}`);
}

async function rejection(promise: Promise<unknown>): Promise<Error & Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    return error as Error & Record<string, unknown>;
  }
  throw new Error("Expected promise to reject");
}

async function expectRestartRequiredDisposal(
  backend: { dispose(): Promise<void> }
): Promise<void> {
  const error = await rejection(backend.dispose());
  expect(error instanceof BackendRestartRequiredError).toBeTrue();
  expect(error).toMatchObject({ code: "backend_restart_required" });
}
