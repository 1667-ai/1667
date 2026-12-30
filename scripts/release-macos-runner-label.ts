import { randomBytes } from "node:crypto";
import path from "node:path";
import { releaseTargetForArtifact } from "../shared/release-targets.js";

const TARGET = "darwin-arm64";
const HOSTED_LABEL = "macos-15";
const ONE_TIME_LABEL = /^release-darwin-arm64-[0-9a-f]{32}$/u;

/** A label that no other workflow can name before the release run starts. */
export function oneTimeMacosRunnerLabel(): string {
  return `release-${TARGET}-${randomBytes(16).toString("hex")}`;
}

/**
 * The native results that a self-hosted runner can attest for this runner
 * label, relative to the directory that holds every native result. A release
 * on the GitHub-hosted runner has none.
 */
export function selfHostedNativeResults(label: string): ReadonlySet<string> {
  if (label === HOSTED_LABEL) return new Set();
  if (!ONE_TIME_LABEL.test(label)) {
    throw new Error("The darwin-arm64 runner label is invalid");
  }
  const executable = path.basename(releaseTargetForArtifact(TARGET).executable);
  return new Set([
    path.join("builds", TARGET, executable),
    path.join("observations", `${TARGET}.json`)
  ]);
}
