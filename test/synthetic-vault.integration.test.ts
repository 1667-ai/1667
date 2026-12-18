import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { resolveExistingProject } from "../cli/src/project-command.js";
import { openProjectBackend } from "../cli/src/vault-project-backend.js";
import type { EdgeReport } from "./fixtures/synthetic-vault/build-edge-stories.js";
import { stripInheritedAcl } from "./state-root-fixture.js";

const BUILDER = path.resolve("test/fixtures/synthetic-vault/build-synthetic-vault.ts");
const CREATES_STORY = /^(create story|scratch story|import a Markdown file)/u;

/**
 * The synthetic vault is rebuilt from its corpus in the current story format.
 * The small build holds every edge-case story. After the builder seals it,
 * 1667 must open the vault, load every story, and accept a new part on each.
 */
test("integration: the small synthetic vault builds, seals, loads, and accepts edits", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-synthetic-vault-"));
  await stripInheritedAcl(root);
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const data = path.join(root, "project");
  const passphraseFile = path.join(root, "vault-password.txt");
  const reportFile = path.join(root, "build-report.json");
  await writeFile(passphraseFile, "synthetic vault test password\n", { mode: 0o600 });

  await promisify(execFile)(process.execPath, [
    "--import", "tsx", BUILDER, "--data", data, "--small",
    "--seal", "--passphrase-file", passphraseFile, "--report", reportFile
  ], { timeout: 240_000 });

  const report = JSON.parse(await readFile(reportFile, "utf8")) as { edges: EdgeReport[] };
  const created = report.edges.filter((edge) => edge.ok && CREATES_STORY.test(edge.case)).length;
  const deleted = report.edges.filter((edge) => edge.ok && edge.case === "delete the story").length;

  const project = await resolveExistingProject({ data, global: false }, "export");
  const backend = await openProjectBackend(project, passphraseFile);
  try {
    const stories = await backend.api.listStories();
    assert.ok(stories.length >= created - deleted,
      `expected at least ${created - deleted} stories, found ${stories.length}`);
    for (const summary of stories) {
      const story = await backend.api.loadStory(summary.id);
      const leaf = story.path.at(-1)?.id ?? null;
      const edited = await backend.api.createNode(summary.id, {
        parentId: leaf,
        text: "A later part, written after the vault was sealed."
      });
      assert.equal(edited.path.at(-1)?.parentId, leaf, `new part on ${JSON.stringify(summary.title.slice(0, 40))}`);
    }
  } finally {
    await backend.dispose();
  }
});
