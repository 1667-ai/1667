import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  releaseRunTimestamp,
  verifyReleaseAttestations
} from "../scripts/release-npm-ci.js";
import { oneTimeMacosRunnerLabel } from "../scripts/release-macos-runner-label.js";
import { PUBLISHED_ARTIFACT_TARGETS, releaseTargetForArtifact } from "../shared/release-targets.js";
import { testNodeExecutable } from "./test-node-executable.js";

const VERSION = "1.2.3";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TIMESTAMP = "2026-07-28T10:20:30.000Z";
const SOURCE_REF = `refs/tags/v${VERSION}`;

test("CI attestation verification checks the exact retained file set", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-npm-ci-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inputs = path.join(root, "inputs");
  const nested = path.join(inputs, "nested");
  const log = path.join(root, "gh.log");
  const gh = path.join(root, "gh");
  await mkdir(nested, { recursive: true });
  await Promise.all([
    writeFile(path.join(inputs, "a"), "a"),
    writeFile(path.join(nested, "b"), "b"),
    writeFile(gh, [
      `#!${testNodeExecutable()}`,
      `require("node:fs").appendFileSync(${JSON.stringify(log)},`
        + " `${JSON.stringify(process.argv.slice(2))}\\n`);",
      "if (process.argv[2] === \"api\") process.stdout.write(\"2026-07-28T10:20:30Z\\n\");",
      ""
    ].join("\n"))
  ]);
  await chmod(gh, 0o755);
  const environment = {
    GITHUB_REPOSITORY: "1667-ai/1667",
    GITHUB_RUN_ID: "12345",
    GITHUB_REF: SOURCE_REF,
    GITHUB_SHA: COMMIT,
    SIGNER_WORKFLOW: "1667-ai/1667/.github/workflows/release-npm.yml",
    GH_TOKEN: "test-token",
    HOME: root
  };
  await assert.rejects(releaseRunTimestamp(environment), /RELEASE_GH_PATH/u);
  assert.equal(await releaseRunTimestamp(environment, gh), TIMESTAMP);
  const verified = await verifyReleaseAttestations(inputs, 2, environment, gh);
  const inputRoot = await realpath(inputs);
  assert.deepEqual(verified.map((file) => path.relative(inputRoot, file)), ["a", "nested/b"]);
  await assert.rejects(
    verifyReleaseAttestations(inputs, 3, environment, gh),
    /2 files, expected 3/u
  );
  await symlink(path.join(inputs, "a"), path.join(inputs, "link"));
  await assert.rejects(
    verifyReleaseAttestations(inputs, 3, environment, gh),
    /symbolic link/u
  );
  const calls = (await readFile(log, "utf8")).trimEnd().split("\n").map((line) => {
    return JSON.parse(line) as string[];
  });
  assert.equal(calls[0]?.[0], "api");
  assert.deepEqual(calls.slice(1).map((args) => args[2]), verified);
  for (const args of calls.slice(1)) {
    assert.ok(args.includes("--deny-self-hosted-runners"));
    assert.ok(args.includes(COMMIT));
  }
});

test("only the macOS results of a release that selected a Mac can be self-hosted", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-npm-ci-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inputs = path.join(root, "native");
  for (const target of PUBLISHED_ARTIFACT_TARGETS) {
    const build = path.join(inputs, "builds", target);
    await mkdir(build, { recursive: true });
    await mkdir(path.join(inputs, "observations"), { recursive: true });
    const executable = path.basename(releaseTargetForArtifact(target).executable);
    await writeFile(path.join(build, executable), target);
    await writeFile(path.join(inputs, "observations", `${target}.json`), target);
  }
  // As the GitHub CLI does, refuse a self-hosted result when the flag is set,
  // and refuse each result without the exact source and signer.
  const gh = path.join(root, "gh");
  const selfHosted = path.join(root, "self-hosted");
  await writeFile(gh, `#!${testNodeExecutable()}
const args = process.argv.slice(2);
const value = (name) => args[args.indexOf(name) + 1];
const target = require("node:fs").readFileSync(args[2], "utf8");
const selfHosted = require("node:fs").readFileSync(${JSON.stringify(selfHosted)}, "utf8");
const refused = value("--source-digest") !== "${COMMIT}"
  || value("--source-ref") !== "${SOURCE_REF}"
  || value("--signer-workflow") !== "1667-ai/1667/.github/workflows/release-npm.yml"
  || (target === selfHosted && args.includes("--deny-self-hosted-runners"));
process.exit(refused ? 1 : 0);
`);
  await chmod(gh, 0o755);
  const verify = async (selfHostedTarget: string, label: string): Promise<string> => {
    await writeFile(selfHosted, selfHostedTarget);
    const { stdout } = await promisify(execFile)(process.execPath, [
      "--import", "tsx",
      fileURLToPath(new URL("../scripts/release-npm-ci.ts", import.meta.url)),
      "verify-attestations", inputs, String(PUBLISHED_ARTIFACT_TARGETS.length * 2), label
    ], {
      env: {
        ...process.env,
        GITHUB_REPOSITORY: "1667-ai/1667",
        GITHUB_REF: SOURCE_REF,
        GITHUB_SHA: COMMIT,
        SIGNER_WORKFLOW: "1667-ai/1667/.github/workflows/release-npm.yml",
        RELEASE_GH_PATH: gh
      }
    });
    return stdout;
  };
  const mac = oneTimeMacosRunnerLabel();
  assert.match(await verify("darwin-arm64", mac), /release attestations/u);
  await assert.rejects(verify("darwin-arm64", "macos-15"), /attestation verify/u);
  await assert.rejects(verify("linux-x64", mac), /attestation verify/u);
  await assert.rejects(verify("darwin-arm64", "self-hosted"), /runner label is invalid/u);
});
