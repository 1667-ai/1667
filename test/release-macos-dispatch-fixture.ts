import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { testNodeExecutable } from "./test-node-executable.js";

export const RELEASE_JOB = {
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_WORKFLOW_REF: "1667-ai/1667/.github/workflows/release-npm.yml@refs/tags/v1.2.3"
};

export interface FakeGitHubOptions {
  /** The job that GitHub gives to the runner. */
  readonly job?: Readonly<Record<string, string>>;
  /** Keep the job active until something stops it. */
  readonly hang?: boolean;
  readonly runs?: ReadonlyArray<{
    readonly id: number;
    readonly status: string;
    readonly head_branch: string;
    /** The number of publish steps that ran. */
    readonly publishSteps: number;
  }>;
  readonly corruptRunner?: boolean;
  /** Start the run, but give no answer. The list then shows the run late. */
  readonly loseDispatchAnswer?: boolean;
  /** The number of reads of the run that fail after the build passes. */
  readonly failedReads?: number;
}

/**
 * GitHub with one repository: a `gh` executable that keeps the state in files,
 * and a runner application that takes one job after a dispatch. As in the real
 * runner, a failed hook does not stop an `if: always()` step.
 */
export async function fakeGitHub(t: TestContext, options: FakeGitHubOptions = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "1667-macos-dispatch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  const temporaryDirectory = path.join(root, "temporary");
  const application = path.join(root, "application");
  for (const directory of [state, temporaryDirectory, application]) await mkdir(directory);

  const jobEnvironment = {
    GITHUB_REPOSITORY: "1667-ai/1667",
    GITHUB_JOB: "build",
    ...RELEASE_JOB,
    ...options.job
  };
  await writeExecutable(path.join(application, "worker.sh"), [
    "#!/bin/bash",
    '/bin/bash -e "$ACTIONS_RUNNER_HOOK_JOB_STARTED"',
    `env > '${state}/job-environment'`,
    ...(options.hang === true
      ? [`sleep 600 & echo $! > '${state}/job-process.new'`,
        `mv '${state}/job-process.new' '${state}/job-process'`, "wait"]
      : []),
    `echo success > '${state}/build'`,
    `rm '${state}/registered'`
  ]);
  await writeExecutable(path.join(application, "run.sh"), [
    "#!/bin/bash",
    `test "$ACTIONS_RUNNER_INPUT_JITCONFIG" = jit-configuration || exit 1`,
    "unset ACTIONS_RUNNER_INPUT_JITCONFIG",
    `until [ -f '${state}/dispatched' ]; do sleep 0.02; done`,
    `${Object.entries(jobEnvironment).map(([name, value]) => `${name}='${value}'`).join(" ")} ./worker.sh`
  ]);
  const archive = path.join(root, "runner.tar.gz");
  execFileSync("/usr/bin/tar", ["-czf", archive, "-C", application, "."]);
  const bytes = readFileSync(archive);
  const server = createServer((_request, response) => response.end(bytes));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const gh = path.join(root, "gh");
  await writeFile(gh, `#!${testNodeExecutable()}
const fs = require("node:fs");
const state = (name) => ${JSON.stringify(state)} + "/" + name;
const args = process.argv.slice(2);
const field = (name) => args.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1);
const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
const resource = args.find((arg) => arg.startsWith("repos/"))
  .replace("repos/1667-ai/1667/actions/", "").split("?")[0];
const reply = (value) => process.stdout.write(JSON.stringify(value));
const earlier = ${JSON.stringify(options.runs ?? [])};
const built = fs.existsSync(state("build"));
const cancelled = fs.existsSync(state("cancelled"));
if (method !== "GET") fs.appendFileSync(state("writes"), method + " " + resource + "\\n");
switch (method + " " + resource) {
  case "GET workflows/release-npm.yml/runs":
    if (fs.existsSync(state("dispatched"))) {
      if (fs.existsSync(state("listed"))) {
        earlier.unshift({ id: 900, status: "queued", head_branch: "v1.2.3" });
      }
      fs.writeFileSync(state("listed"), "");
    }
    reply({ workflow_runs: earlier });
    break;
  case "GET runners/downloads":
    reply([{
      os: "osx",
      architecture: "arm64",
      download_url: "http://127.0.0.1:${(server.address() as AddressInfo).port}/runner.tar.gz",
      sha256_checksum: "${createHash("sha256").update(options.corruptRunner === true ? "other" : bytes).digest("hex")}"
    }]);
    break;
  case "POST runners/generate-jitconfig":
    fs.writeFileSync(state("registered"), JSON.stringify({
      name: field("name"),
      labels: args.filter((arg) => arg.startsWith("labels[]=")).map((arg) => arg.slice(9))
    }));
    fs.copyFileSync(state("registered"), state("registration"));
    reply({ encoded_jit_config: "jit-configuration" });
    break;
  case "GET runners":
    reply({
      runners: fs.existsSync(state("registered"))
        ? [{ id: 7, name: JSON.parse(fs.readFileSync(state("registered"), "utf8")).name }]
        : []
    });
    break;
  case "DELETE runners/7":
    fs.unlinkSync(state("registered"));
    break;
  case "POST workflows/release-npm.yml/dispatches":
    fs.writeFileSync(state("dispatched"), JSON.stringify({
      ref: field("ref"),
      version: field("inputs[version]"),
      runner: field("inputs[darwin_arm64_runner]")
    }));
    if (${options.loseDispatchAnswer === true}) throw new Error("connection reset");
    reply({ workflow_run_id: 900, html_url: "https://github.test/runs/900" });
    break;
  case "POST runs/900/cancel":
    // GitHub sometimes fails one request.
    if (!fs.existsSync(state("cancel-failed"))) {
      fs.writeFileSync(state("cancel-failed"), "");
      throw new Error("service unavailable");
    }
    fs.writeFileSync(state("cancelled"), "");
    reply({});
    break;
  case "GET runs/900":
    if (${options.failedReads ?? 0} > 0) {
      while (!fs.existsSync(state("build"))) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
      const failed = fs.existsSync(state("failed-reads"))
        ? fs.readFileSync(state("failed-reads"), "utf8").length : 0;
      if (failed < ${options.failedReads ?? 0}) {
        fs.appendFileSync(state("failed-reads"), ".");
        throw new Error("service unavailable");
      }
    }
    reply({ id: 900, status: cancelled ? "completed" : "in_progress" });
    break;
  case "GET runs/900/jobs":
    reply([{ jobs: [{
      name: "build-darwin-arm64",
      status: built ? "completed" : "queued",
      conclusion: built ? "success" : null,
      steps: []
    }] }]);
    break;
  default: {
    const run = earlier.find((entry) => "GET runs/" + entry.id + "/jobs" === method + " " + resource);
    if (run === undefined) throw new Error("unexpected request " + method + " " + resource);
    reply([{ jobs: [{
      name: "publish",
      status: "completed",
      conclusion: run.publishSteps === 0 ? "skipped" : "failure",
      steps: Array(run.publishSteps).fill({})
    }] }]);
  }
}
`);
  await chmod(gh, 0o755);

  const read = (name: string): string | null => {
    const file = path.join(state, name);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  };
  return {
    gh,
    temporaryDirectory,
    read,
    /** What a stopped script left on GitHub and on the Mac. */
    async residue(): Promise<readonly string[]> {
      return [
        ...(read("registered") === null ? [] : ["runner"]),
        ...await readdir(temporaryDirectory)
      ];
    }
  };
}

async function writeExecutable(file: string, lines: readonly string[]): Promise<void> {
  await writeFile(file, `${lines.join("\n")}\n`);
  await chmod(file, 0o755);
}
