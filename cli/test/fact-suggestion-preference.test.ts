import { afterEach, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { cp, mkdir } from "node:fs/promises";
import { promisify } from "node:util";
import { startHttpListener } from "../../server/http-listener.js";
import { cleanupWebProcesses, scratchProject, STANDALONE_ENTRY } from "./web-e2e-fixture.js";

afterEach(cleanupWebProcesses);

test.skipIf(process.platform !== "linux")("HTTP opt-in follows the directory across ports and excludes copies", async () => {
  const { dataDir, env } = await scratchProject();
  const machineDir = env.AI_1667_STATE!;
  await mkdir(machineDir, { mode: 0o700 });
  const render = async (origin: string, keys: string) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      STANDALONE_ENTRY, "--url=" + origin, "--render-once", "--size=96x24",
      "--keys", ":fact state suggestions\r" + keys
    ], { env, timeout: 12_000 });
    return stdout;
  };

  const first = await startHttpListener({ dataDir, machineDir, port: 0 });
  try {
    expect(await render(first.origin, "s")).toContain("Fact State suggestions on");
  } finally {
    await first.close();
  }

  // The copy has the same story and lineage. Give it the original port.
  const copy = dataDir + "-copy";
  await cp(dataDir, copy, { recursive: true });
  const copied = await startHttpListener({ dataDir: copy, machineDir, port: Number(new URL(first.origin).port) });
  try {
    expect(await render(copied.origin, "")).toContain("Fact State suggestions off");
    const next = await startHttpListener({ dataDir, machineDir, port: 0 });
    try {
      expect(await render(next.origin, "")).toContain("Fact State suggestions on");
    } finally {
      await next.close();
    }
  } finally {
    await copied.close();
  }
}, 30_000);
