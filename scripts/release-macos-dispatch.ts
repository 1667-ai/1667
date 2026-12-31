#!/usr/bin/env -S node --import tsx

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isSemVer } from "../shared/semver.js";
import { assertRunnerBuildsTarget } from "./release-github-assets.js";
import { runReleaseGh, type GitHubReleaseEnvironment } from "./release-github-client.js";
import { oneTimeMacosRunnerLabel } from "./release-macos-runner-label.js";

const execFileAsync = promisify(execFile);
const REPOSITORY = "1667-ai/1667";
const WORKFLOW = "release-npm.yml";
const BUILD_JOB_ID = "build";
const BUILD_JOB = "build-darwin-arm64";
const PUBLISH_JOB = "publish";
/** The first API version that answers a dispatch with the workflow run ID. */
const API_VERSION = "2026-03-10";
/** GitHub gives this ID to the default runner group. */
const DEFAULT_RUNNER_GROUP = 1;
const SHA256 = /^[0-9a-f]{64}$/u;
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const POLL_INTERVAL_MS = 10_000;
const MAX_POLL_FAILURES = 12;
/** Polls that GitHub gets to record a job result after the runner stops. */
const MAX_POLLS_WITHOUT_RUNNER = 12;
const STOP_GRACE_MS = 10_000;
/** GitHub can list a new run some seconds after its dispatch. */
const MAX_RUN_LOOKUPS = 5;
const RUN_LOOKUP_INTERVAL_MS = 2_000;
const MAX_CLEANUP_ATTEMPTS = 5;
const CLEANUP_INTERVAL_MS = 2_000;
const REFUSAL_SUFFIX = ".refused";

export interface MacosReleaseOptions {
  readonly version: string;
  readonly gh: string;
  readonly environment: GitHubReleaseEnvironment;
  readonly signal: AbortSignal;
  readonly report: (message: string) => void;
  /** The parent of the temporary runner directory. */
  readonly temporaryDirectory?: string;
  readonly pollIntervalMs?: number;
}

interface WorkflowRun {
  readonly id: number;
  readonly status: string;
  readonly head_branch: string | null;
}

interface WorkflowJob {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  /** A job that no runner took has no steps. */
  readonly steps: readonly unknown[];
}

/**
 * Starts one release and builds its darwin-arm64 package on this Mac. The
 * runner accepts one job. It is gone from GitHub and from this Mac when the
 * function settles. A release whose macOS build did not pass is cancelled,
 * because no other runner can ever take its one-time label.
 */
export async function dispatchMacosRelease(options: MacosReleaseOptions): Promise<void> {
  const { version, signal, report } = options;
  if (!isSemVer(version)) throw new Error(`${version} is not a release version`);
  const github = new GitHubActions(options.gh, options.environment);
  const earlierRuns = await requireUnpublishedVersion(github, version);

  const label = oneTimeMacosRunnerLabel();
  // A short path keeps Unix sockets of the build below the macOS limit.
  const root = await realpath(
    await mkdtemp(path.join(options.temporaryDirectory ?? "/tmp", "1667-release-"))
  );
  let runner: RunnerProcess | null = null;
  let run: { readonly id: number; readonly url: string } | null = null;
  let built = false;
  let registered = false;
  let dispatched = false;
  const failures: unknown[] = [];
  try {
    report("Downloading the GitHub Actions runner");
    await installRunner(github, root, signal);
    const guard = await writeJobGuard(root, version);
    signal.throwIfAborted();
    registered = true;
    const configuration = await github.registerRunner(label);
    runner = await startRunner(root, options.gh, guard, configuration);
    signal.throwIfAborted();
    dispatched = true;
    run = await github.dispatch(version, label);
    report(`Release run: ${run.url}`);
    built = await waitForBuild(github, run.id, runner, guard, options);
    if (!built) throw new Error(`${BUILD_JOB} did not pass in ${run.url}`);
    report(`${BUILD_JOB} passed. The release continues on GitHub-hosted runners`);
  } catch (error) {
    failures.push(signal.aborted ? new Error("The release was interrupted") : error);
  }

  // One failed request must not leave a run in the queue for a runner that is
  // gone, or a runner on GitHub.
  const cleanup = async (action: () => Promise<void>): Promise<void> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await action();
      } catch (error) {
        if (attempt === MAX_CLEANUP_ATTEMPTS) {
          failures.push(error);
          return;
        }
        await delay(options.pollIntervalMs ?? CLEANUP_INTERVAL_MS);
      }
    }
  };
  if (!built && dispatched) {
    const answered = run?.id;
    await cleanup(async () => {
      // An interrupt or a network failure can hide the answer to a dispatch
      // that GitHub accepted.
      const id = answered ?? await findNewRun(github, version, earlierRuns, options);
      if (id === null) {
        report(`GitHub shows no new release run for ${version}`);
      } else if (!signal.aborted && await github.macosBuildPassed(id)) {
        // Failed reads hid the result. The later jobs of a good release can be
        // in progress, so nothing failed and nothing is cancelled.
        built = true;
        failures.length = 0;
        report(`${BUILD_JOB} passed. The release continues on GitHub-hosted runners`);
      } else if (await github.cancelRun(id)) {
        report("Cancelled the release run");
      }
    });
  }
  const started = runner;
  if (started !== null) await cleanup(() => stopRunner(started, built));
  if (registered) await cleanup(() => github.removeRunner(label));
  await cleanup(() => rm(root, { recursive: true, force: true }));
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) {
    throw new Error(failures.map((failure) => messageOf(failure)).join("\n"), {
      cause: failures[0]
    });
  }
}

/**
 * A second run of one version builds different bytes, and the publication
 * ledger refuses them. So a new run is safe only while no earlier run reached
 * the publish job. Returns the IDs of the earlier runs.
 */
async function requireUnpublishedVersion(
  github: GitHubActions,
  version: string
): Promise<ReadonlySet<number>> {
  const runs = await github.releaseRuns();
  const active = runs.find((run) => run.status !== "completed");
  if (active !== undefined) {
    throw new Error(`Release run ${active.id} is not complete. Cancel it or wait for it`);
  }
  for (const run of runs.filter((entry) => entry.head_branch === `v${version}`)) {
    const jobs = await github.jobs(run.id, "all");
    if (jobs.some((job) => job.name === PUBLISH_JOB && job.steps.length > 0)) {
      throw new Error(
        `Release run ${run.id} started the publication of ${version}. Rerun its failed jobs`
      );
    }
  }
  return new Set(runs.map((run) => run.id));
}

async function findNewRun(
  github: GitHubActions,
  version: string,
  earlierRuns: ReadonlySet<number>,
  options: MacosReleaseOptions
): Promise<number | null> {
  for (let lookup = 1; ; lookup += 1) {
    const run = (await github.releaseRuns()).find((entry) => {
      return entry.head_branch === `v${version}` && !earlierRuns.has(entry.id);
    });
    if (run !== undefined) return run.id;
    if (lookup === MAX_RUN_LOOKUPS) return null;
    await delay(options.pollIntervalMs ?? RUN_LOOKUP_INTERVAL_MS);
  }
}

async function installRunner(
  github: GitHubActions,
  root: string,
  signal: AbortSignal
): Promise<void> {
  const application = await github.macosRunnerApplication();
  const response = await fetch(application.url, { signal });
  if (!response.ok) throw new Error(`The runner download returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== application.sha256) {
    throw new Error("The runner download does not match the digest that GitHub reports");
  }
  const archive = path.join(root, "runner.tar.gz");
  await writeFile(archive, bytes);
  const directory = path.join(root, "runner");
  await mkdir(directory);
  await execFileAsync("/usr/bin/tar", ["-xzf", archive, "-C", directory], { signal });
  await rm(archive);
}

/**
 * GitHub publishes the label of a queued job. This guard refuses a job that is
 * not the release build, for example the job of a pull request that copies the
 * label. The runner still runs `if: always()` steps after a failed hook, so
 * the guard stops the worker process, which is its parent.
 */
async function writeJobGuard(root: string, version: string): Promise<string> {
  const guard = path.join(root, "job-guard.sh");
  const workflow = `${REPOSITORY}/.github/workflows/${WORKFLOW}@refs/tags/v${version}`;
  await writeFile(guard, [
    "#!/bin/bash",
    `if [ "$GITHUB_REPOSITORY" != '${REPOSITORY}' ] \\`,
    `  || [ "$GITHUB_EVENT_NAME" != workflow_dispatch ] \\`,
    `  || [ "$GITHUB_WORKFLOW_REF" != '${workflow}' ] \\`,
    `  || [ "$GITHUB_JOB" != ${BUILD_JOB_ID} ]; then`,
    `  printf '%s of %s' "$GITHUB_EVENT_NAME" "$GITHUB_WORKFLOW_REF" > "$0${REFUSAL_SUFFIX}"`,
    `  kill -KILL "$PPID"`,
    "  exit 1",
    "fi",
    ""
  ].join("\n"));
  await chmod(guard, 0o700);
  return guard;
}

interface RunnerProcess {
  readonly child: ChildProcess;
  readonly exited: Promise<void>;
  running: boolean;
}

/**
 * Starts the runner with an empty home directory and only the system tools and
 * `gh` on its path. The actions then install Node and Bun below the temporary
 * directory, and no credential of the maintainer is in the job environment.
 */
async function startRunner(
  root: string,
  gh: string,
  guard: string,
  configuration: string
): Promise<RunnerProcess> {
  const home = path.join(root, "home");
  const tools = path.join(root, "bin");
  await mkdir(home);
  await mkdir(tools);
  await symlink(realpathSync(gh), path.join(tools, "gh"));
  const directory = path.join(root, "runner");
  const child = spawn(path.join(directory, "run.sh"), [], {
    cwd: directory,
    // A process group of its own lets the cleanup stop each process of the job.
    detached: true,
    env: {
      HOME: home,
      LANG: "en_US.UTF-8",
      PATH: `${tools}:${SYSTEM_PATH}`,
      // The runner removes this variable from its environment when it starts.
      ACTIONS_RUNNER_INPUT_JITCONFIG: configuration,
      ACTIONS_RUNNER_HOOK_JOB_STARTED: guard
    },
    stdio: ["ignore", "inherit", "inherit"]
  });
  const runner: RunnerProcess = {
    child,
    running: true,
    exited: new Promise((resolve) => {
      const settle = (): void => {
        runner.running = false;
        resolve();
      };
      child.once("exit", settle);
      child.once("error", settle);
    })
  };
  return runner;
}

async function stopRunner(runner: RunnerProcess, jobPassed: boolean): Promise<void> {
  const { pid } = runner.child;
  if (pid === undefined) return;
  const signalGroup = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-pid, signal);
    } catch (error) {
      // macOS reports EPERM for a group that holds only finished processes.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ESRCH" && code !== "EPERM") throw error;
    }
  };
  const exitedInTime = (): Promise<void> => {
    return Promise.race([runner.exited, delay(STOP_GRACE_MS, undefined, { ref: false })]);
  };
  // The runner stops itself after its job.
  if (jobPassed) await exitedInTime();
  if (runner.running) {
    signalGroup("SIGINT");
    await exitedInTime();
  }
  signalGroup("SIGKILL");
  await runner.exited;
}

async function waitForBuild(
  github: GitHubActions,
  runId: number,
  runner: RunnerProcess,
  guard: string,
  options: MacosReleaseOptions
): Promise<boolean> {
  const interval = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const refusal = `${guard}${REFUSAL_SUFFIX}`;
  let failures = 0;
  let pollsWithoutRunner = 0;
  for (;;) {
    await delay(interval, undefined, { signal: options.signal });
    if (existsSync(refusal)) {
      const job = readFileSync(refusal, "utf8");
      throw new Error(`The runner refused a job that is not the release build: ${job}`);
    }
    if (!runner.running) pollsWithoutRunner += 1;
    try {
      const completed = (await github.run(runId)).status === "completed";
      const job = await github.macosBuild(runId);
      failures = 0;
      if (job?.status === "completed") return job.conclusion === "success";
      if (completed) return false;
    } catch (error) {
      // One failed read must not cancel a good release.
      failures += 1;
      if (failures === MAX_POLL_FAILURES) throw error;
    }
    if (pollsWithoutRunner === MAX_POLLS_WITHOUT_RUNNER) return false;
  }
}

class GitHubActions {
  readonly #gh: string;
  readonly #environment: GitHubReleaseEnvironment;

  constructor(gh: string, environment: GitHubReleaseEnvironment) {
    this.#gh = realpathSync(gh);
    this.#environment = environment;
  }

  async releaseRuns(): Promise<readonly WorkflowRun[]> {
    const { workflow_runs: runs } = await this.#api<{ workflow_runs: WorkflowRun[] }>(
      `workflows/${WORKFLOW}/runs?per_page=100`
    );
    return runs;
  }

  run(runId: number): Promise<WorkflowRun> {
    return this.#api(`runs/${runId}`);
  }

  async jobs(runId: number, filter: "all" | "latest"): Promise<readonly WorkflowJob[]> {
    const pages = await this.#api<ReadonlyArray<{ jobs: WorkflowJob[] }>>(
      `runs/${runId}/jobs?filter=${filter}&per_page=100`,
      ["--paginate", "--slurp"]
    );
    return pages.flatMap((page) => page.jobs);
  }

  async macosBuild(runId: number): Promise<WorkflowJob | undefined> {
    return (await this.jobs(runId, "latest")).find((job) => job.name === BUILD_JOB);
  }

  async macosBuildPassed(runId: number): Promise<boolean> {
    return (await this.macosBuild(runId))?.conclusion === "success";
  }

  async macosRunnerApplication(): Promise<{ readonly url: string; readonly sha256: string }> {
    const applications = await this.#api<ReadonlyArray<{
      os: string;
      architecture: string;
      download_url: string;
      sha256_checksum?: string;
    }>>("runners/downloads");
    const application = applications.find((entry) => {
      return entry.os === "osx" && entry.architecture === "arm64";
    });
    const sha256 = application?.sha256_checksum;
    if (application === undefined || sha256 === undefined || !SHA256.test(sha256)) {
      throw new Error("GitHub reports no verifiable runner for this Mac");
    }
    return { url: application.download_url, sha256 };
  }

  async registerRunner(label: string): Promise<string> {
    const { encoded_jit_config: configuration } = await this.#api<{
      encoded_jit_config: string;
    }>("runners/generate-jitconfig", [
      "--method", "POST",
      "-f", `name=${label}`,
      "-F", `runner_group_id=${DEFAULT_RUNNER_GROUP}`,
      "-f", `labels[]=${label}`
    ]);
    return configuration;
  }

  /** The name finds the runner also when the answer to its registration was
   *  lost. GitHub removes the runner itself after its job. */
  async removeRunner(name: string): Promise<void> {
    for (const id of await this.#runnerIds(name)) {
      try {
        await this.#api(`runners/${id}`, ["--method", "DELETE"]);
      } catch (error) {
        if ((await this.#runnerIds(name)).includes(id)) throw error;
      }
    }
  }

  async dispatch(
    version: string,
    label: string
  ): Promise<{ readonly id: number; readonly url: string }> {
    const run = await this.#api<{ workflow_run_id: number; html_url: string }>(
      `workflows/${WORKFLOW}/dispatches`,
      [
        "--method", "POST",
        "-f", `ref=v${version}`,
        "-f", `inputs[version]=${version}`,
        "-f", `inputs[darwin_arm64_runner]=${label}`
      ]
    );
    return { id: run.workflow_run_id, url: run.html_url };
  }

  /** Returns false when the run was already complete. */
  async cancelRun(runId: number): Promise<boolean> {
    if ((await this.run(runId)).status === "completed") return false;
    await this.#api(`runs/${runId}/cancel`, ["--method", "POST"]);
    return true;
  }

  async #runnerIds(name: string): Promise<readonly number[]> {
    const { runners } = await this.#api<{ runners: Array<{ id: number; name: string }> }>(
      `runners?name=${name}`
    );
    return runners.filter((runner) => runner.name === name).map((runner) => runner.id);
  }

  async #api<Result>(resource: string, options: readonly string[] = []): Promise<Result> {
    const { stdout } = await runReleaseGh(this.#gh, [
      "api",
      "-H", `X-GitHub-Api-Version: ${API_VERSION}`,
      `repos/${REPOSITORY}/actions/${resource}`,
      ...options
    ], this.#environment, { timeoutMs: 60_000 });
    return (stdout === "" ? undefined : JSON.parse(stdout)) as Result;
  }
}

async function ghOnPath(): Promise<string> {
  try {
    const { stdout } = await execFileAsync("/bin/bash", ["-c", "command -v gh"], {
      encoding: "utf8"
    });
    return stdout.trim();
  } catch (error) {
    throw new Error("The GitHub CLI is not on the path", { cause: error });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMainModule(): boolean {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const interruption = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => interruption.abort());
  }
  // A closed terminal must not stop the cleanup.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
  const report = (message: string): void => {
    process.stdout.write(`release-macos-dispatch: ${message}\n`);
  };
  try {
    const [version] = process.argv.slice(2);
    if (process.argv.length !== 3 || version === undefined) {
      throw new Error("usage: release-macos-dispatch.ts <version>");
    }
    assertRunnerBuildsTarget("darwin-arm64", process.platform, process.arch);
    await dispatchMacosRelease({
      version,
      gh: await ghOnPath(),
      environment: process.env,
      signal: interruption.signal,
      report
    });
  } catch (error) {
    process.stderr.write(`release-macos-dispatch: ${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}
