import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { dispatchMacosRelease } from "../scripts/release-macos-dispatch.js";
import { fakeGitHub } from "./release-macos-dispatch-fixture.js";

const VERSION = "1.2.3";
const TOKEN = "maintainer-token";
const BLOCKED_RUN = { id: 1, status: "completed", head_branch: "v1.2.3", publishSteps: 0 };

type GitHub = Awaited<ReturnType<typeof fakeGitHub>>;

function dispatch(github: GitHub, signal = new AbortController().signal): Promise<void> {
  return dispatchMacosRelease({
    version: VERSION,
    gh: github.gh,
    environment: { GH_TOKEN: TOKEN, HOME: "/maintainer-home" },
    signal,
    report: () => undefined,
    temporaryDirectory: github.temporaryDirectory,
    pollIntervalMs: 50
  });
}

test("a Mac builds one release job and keeps no runner", async (t) => {
  // The earlier run waited for a GitHub-hosted runner and published nothing.
  const github = await fakeGitHub(t, { runs: [BLOCKED_RUN] });
  process.env.MAINTAINER_SECRET = TOKEN;
  t.after(() => { delete process.env.MAINTAINER_SECRET; });
  await dispatch(github);

  const release = JSON.parse(github.read("dispatched")!) as Record<string, string>;
  const runner = JSON.parse(github.read("registration")!) as { labels: string[] };
  assert.equal(release.ref, "v1.2.3");
  assert.equal(release.version, VERSION);
  assert.match(release.runner!, /^release-darwin-arm64-[0-9a-f]{32}$/u);
  // Another label lets the runner take the job of another workflow.
  assert.deepEqual(runner.labels, [release.runner]);

  const environment = github.read("job-environment")!;
  assert.doesNotMatch(environment, /maintainer-(?:token|home)|jit-configuration/u);
  assert.match(environment, new RegExp(`^HOME=.*${github.temporaryDirectory}/`, "mu"));
  assert.equal(github.read("cancelled"), null);
  assert.deepEqual(await github.residue(), []);
});

test("the runner stops before a step of a job that copied its label", async (t) => {
  const github = await fakeGitHub(t, {
    job: {
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_WORKFLOW_REF: "1667-ai/1667/.github/workflows/ci.yml@refs/pull/9/merge"
    }
  });
  await assert.rejects(dispatch(github), /refused a job.*pull_request of .*refs\/pull\/9\/merge/u);
  assert.equal(github.read("job-environment"), null);
  assert.notEqual(github.read("cancelled"), null);
  assert.deepEqual(await github.residue(), []);
});

test("an interrupted release stops the job, the run, and the runner", async (t) => {
  const github = await fakeGitHub(t, { hang: true });
  const interruption = new AbortController();
  const release = dispatch(github, interruption.signal);
  const rejected = assert.rejects(release, /interrupted/u);
  while (github.read("job-process") === null) await delay(20);
  const job = Number(github.read("job-process"));
  interruption.abort();
  await rejected;
  assert.throws(() => process.kill(job, 0), { code: "ESRCH" });
  assert.notEqual(github.read("cancelled"), null);
  assert.deepEqual(await github.residue(), []);
});

test("a release that starts without an answer from GitHub is cancelled", async (t) => {
  const github = await fakeGitHub(t, {
    runs: [BLOCKED_RUN],
    hang: true,
    loseDispatchAnswer: true
  });
  await assert.rejects(dispatch(github), /connection reset/u);
  assert.notEqual(github.read("cancelled"), null);
  assert.deepEqual(await github.residue(), []);
});

test("a release whose macOS build passed continues after GitHub stops answering", async (t) => {
  // The script stops waiting after 12 failed reads. Then GitHub answers again.
  const github = await fakeGitHub(t, { failedReads: 12 });
  await dispatch(github);
  assert.equal(github.read("failed-reads")?.length, 12);
  assert.equal(github.read("cancelled"), null);
  assert.deepEqual(await github.residue(), []);
});

test("nothing starts when a second release run is unsafe or the runner is altered", async (t) => {
  const cases = [
    { runs: [{ ...BLOCKED_RUN, publishSteps: 3 }], reason: /started the publication of 1\.2\.3/u },
    { runs: [{ ...BLOCKED_RUN, status: "queued" }], reason: /is not complete/u },
    { corruptRunner: true, reason: /does not match the digest/u }
  ];
  await Promise.all(cases.map(async ({ reason, ...options }) => {
    const github = await fakeGitHub(t, options);
    await assert.rejects(dispatch(github), reason);
    assert.equal(github.read("writes"), null);
    assert.deepEqual(await github.residue(), []);
  }));
});
