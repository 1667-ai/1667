import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  chmod,
  mkdtemp,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  NpmRegistryPendingError
} from "../scripts/release-npm-provenance.js";
import {
  npmDistTagForVersion,
  NpmReleaseRegistry
} from "../scripts/release-npm-registry.js";
import {
  NpmPublicationAlreadyExistsError,
  NpmPublicationPendingTimeoutError,
  publishNpmRelease,
  type NpmPublicationPackage
} from "../scripts/release-npm-publisher.js";
import { PUBLISHED_RELEASE_TARGETS, RELEASE_LAUNCHER_PACKAGE } from "../shared/release-targets.js";
import { testNodeExecutable } from "./test-node-executable.js";

const VERSION = "1.2.3";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SOURCE_REF = `refs/tags/v${VERSION}`;
const PROVENANCE_CERTIFICATE = readFileSync(
  new URL("fixtures/npm-provenance-certificate.base64", import.meta.url),
  "utf8"
).trim();

test("a non-zero audit with invalid evidence fails without polling", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-npm-audit-invalid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const npmCli = path.join(root, "npm.cjs");
  await writeFakeNpm(npmCli, {
    invalid: [{ name: RELEASE_LAUNCHER_PACKAGE, version: VERSION }],
    missing: [],
    verified: []
  });
  let sleeps = 0;
  const registry = registryFor(npmCli, async () => {
    sleeps += 1;
  });
  await assert.rejects(
    registry.waitUntilVerified([publicationPackage()]),
    /invalid evidence/u
  );
  assert.equal(sleeps, 0);
});

test("a non-zero audit with missing evidence retries its structured result", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-npm-audit-missing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const npmCli = path.join(root, "npm.cjs");
  const count = path.join(root, "audit-count");
  const expected = publicationPackage();
  const verified = provenanceAudit(expected);
  await writeFile(npmCli, [
    'const fs = require("node:fs");',
    `const count = ${JSON.stringify(count)};`,
    'if (process.argv[2] === "audit") {',
    "  const attempt = fs.existsSync(count) ? Number(fs.readFileSync(count)) + 1 : 1;",
    "  fs.writeFileSync(count, String(attempt));",
    "  if (attempt === 1) {",
    `    process.stdout.write(${JSON.stringify(JSON.stringify({
      invalid: [],
      missing: [{ name: expected.name, version: expected.version }],
      verified: []
    }))});`,
    "    process.exitCode = 1;",
    "  } else {",
    `    process.stdout.write(${JSON.stringify(JSON.stringify(verified))});`,
    "  }",
    "}",
    ""
  ].join("\n"));
  await chmod(npmCli, 0o755);
  let sleeps = 0;
  const registry = registryFor(npmCli, async () => {
    sleeps += 1;
  });
  await registry.waitUntilVerified([expected]);
  assert.equal(sleeps, 1);
});

test("omitted npm audit arrays retry until the structured result is complete", async (t) => {
  for (const field of ["invalid", "missing", "verified"] as const) {
    await t.test(field, async (t) => {
      const root = await mkdtemp(path.join(tmpdir(), `1667-npm-audit-omitted-${field}-`));
      t.after(() => rm(root, { recursive: true, force: true }));
      const npmCli = path.join(root, "npm.cjs");
      const count = path.join(root, "audit-count");
      const expected = publicationPackage();
      const verified = provenanceAudit(expected);
      const incomplete = structuredClone(verified) as Record<string, unknown>;
      delete incomplete[field];
      await writeSequencedFakeNpm(npmCli, count, incomplete, verified);
      let sleeps = 0;
      const registry = registryFor(npmCli, async () => {
        sleeps += 1;
      });

      await registry.waitUntilVerified([expected]);

      assert.equal(sleeps, 1);
    });
  }
});

test("present npm audit arrays with the wrong type fail without polling", async (t) => {
  for (const field of ["invalid", "missing", "verified"] as const) {
    await t.test(field, async (t) => {
      const root = await mkdtemp(path.join(tmpdir(), `1667-npm-audit-malformed-${field}-`));
      t.after(() => rm(root, { recursive: true, force: true }));
      const npmCli = path.join(root, "npm.cjs");
      const expected = publicationPackage();
      const malformed = structuredClone(provenanceAudit(expected)) as Record<string, unknown>;
      malformed[field] = {};
      await writeFakeNpm(npmCli, malformed);
      let sleeps = 0;
      const registry = registryFor(npmCli, async () => {
        sleeps += 1;
      });

      await assert.rejects(
        registry.waitUntilVerified([expected]),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.ok(!(error instanceof NpmRegistryPendingError));
          assert.match(error.message, /must be an array/u);
          return true;
        }
      );
      assert.equal(sleeps, 0);
    });
  }
});

test("npm's immutable-version refusal becomes a recoverable publication result", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-npm-publish-conflict-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const npmCli = path.join(root, "npm.cjs");
  await writeFile(npmCli, [
    'if (process.argv[2] === "publish") {',
    '  process.stderr.write("npm error code E403\\n");',
    '  process.stderr.write("npm error You cannot publish over the previously published versions\\n");',
    "  process.exitCode = 1;",
    "}",
    ""
  ].join("\n"));
  await chmod(npmCli, 0o755);
  const registry = registryFor(npmCli, async () => undefined);
  await assert.rejects(
    registry.publish(publicationPackage()),
    NpmPublicationAlreadyExistsError
  );
});

test("a staged npm version must pass verification before the next package", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-npm-staged-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const npmCli = path.join(root, "npm.cjs");
  const attempts = path.join(root, "writes");
  await writeFile(npmCli, [
    'const fs = require("node:fs");',
    'if (process.argv[2] === "publish") {',
    `  fs.appendFileSync(${JSON.stringify(attempts)}, process.argv[3] + "\\n");`,
    '  console.error("npm error code E409");',
    `  console.error('npm error 409 Conflict - Cannot publish over previously staged version "${VERSION}".');`,
    "  process.exitCode = 1;",
    "}"
  ].join("\n"));
  const platforms = PUBLISHED_RELEASE_TARGETS.map(({ artifactTarget, packageName }) => ({
    ...publicationPackage(),
    artifactTarget,
    name: packageName,
    tarballPath: path.join(root, `${artifactTarget}.tgz`)
  }));
  const first = platforms[0]!;
  let now = 0;
  const registry = new NpmReleaseRegistry({
    npm: { nodeExecutable: testNodeExecutable(), npmCli },
    sourceCommit: COMMIT,
    sourceRef: SOURCE_REF,
    now: () => now,
    sleep: async (ms) => { now += ms; },
    pollIntervalMs: 60_000,
    fetch: async () => {
      if (now < 35 * 60_000) return new Response(null, { status: 404 });
      return Response.json({ name: first.name, version: VERSION, dist: { integrity: "sha512-wrong" } });
    }
  });
  const guard = { async assertWritable() {} };
  await assert.rejects(publishNpmRelease([publicationPackage(), ...platforms], registry, {
    ...guard,
    async status() { return "fresh"; },
    async recordAttempt() { return "created"; }
  }, guard), /different registry digest/u);
  assert.equal(readFileSync(attempts, "utf8"), first.tarballPath + "\n");
});

test("an unrelated npm conflict still stops publication", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "1667-npm-conflict-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const npmCli = path.join(root, "npm.cjs");
  await writeFile(npmCli, [
    'console.error("npm error code E409");',
    'console.error("npm error 409 Conflict");',
    "process.exitCode = 1;"
  ].join("\n"));
  await assert.rejects(registryFor(npmCli, async () => {}).publish(publicationPackage()), /E409/u);
});

test("a validation timeout identifies the package and the last registry result", async () => {
  let now = 0;
  const registry = new NpmReleaseRegistry({
    npm: { nodeExecutable: testNodeExecutable(), npmCli: testNodeExecutable() },
    sourceCommit: COMMIT,
    sourceRef: SOURCE_REF,
    now: () => now,
    sleep: async (ms) => { now += ms; },
    pollIntervalMs: 60_000,
    fetch: async () => new Response(null, { status: 404 })
  });
  await assert.rejects(registry.waitUntilVerified([publicationPackage()]), (error) => {
    assert.ok(error instanceof NpmPublicationPendingTimeoutError);
    assert.match(error.message, /@1667-ai\/cli@1\.2\.3 is not visible/u);
    return true;
  });
});

function registryFor(
  npmCli: string,
  sleep: (milliseconds: number) => Promise<void>
): NpmReleaseRegistry {
  const expected = publicationPackage();
  // The injected clock moves only when the registry sleeps, so the visibility
  // deadline measures polls and not the real npm starts that each poll makes.
  let now = 0;
  return new NpmReleaseRegistry({
    npm: { nodeExecutable: testNodeExecutable(), npmCli },
    sourceCommit: COMMIT,
    sourceRef: SOURCE_REF,
    visibilityTimeoutMs: 1_000,
    pollIntervalMs: 1,
    now: () => now,
    fetch: async (input) => {
      const exactVersion = new URL(String(input)).pathname.endsWith(`/${VERSION}`);
      return new Response(JSON.stringify(exactVersion ? {
        name: expected.name,
        version: expected.version,
        dist: {
          integrity: expected.integrity,
          attestations: {
            url: "https://registry.npmjs.org/-/npm/v1/attestations/test"
          }
        }
      } : {
        name: expected.name,
        "dist-tags": { [npmDistTagForVersion(expected.version)]: expected.version }
      }), {
        headers: { "content-type": "application/json" },
        status: 200
      });
    },
    sleep: async (milliseconds) => {
      now += milliseconds;
      await sleep(milliseconds);
    }
  });
}

async function writeFakeNpm(file: string, audit: unknown): Promise<void> {
  await writeFile(file, [
    'if (process.argv[2] === "audit") {',
    `  process.stdout.write(${JSON.stringify(JSON.stringify(audit))});`,
    "  process.exitCode = 1;",
    "}",
    ""
  ].join("\n"));
  await chmod(file, 0o755);
}

async function writeSequencedFakeNpm(
  file: string,
  count: string,
  firstAudit: unknown,
  finalAudit: unknown
): Promise<void> {
  await writeFile(file, [
    'const fs = require("node:fs");',
    `const count = ${JSON.stringify(count)};`,
    'if (process.argv[2] === "audit") {',
    "  const attempt = fs.existsSync(count) ? Number(fs.readFileSync(count)) + 1 : 1;",
    "  fs.writeFileSync(count, String(attempt));",
    `  process.stdout.write(attempt === 1 ? ${
      JSON.stringify(JSON.stringify(firstAudit))
    } : ${JSON.stringify(JSON.stringify(finalAudit))});`,
    "}",
    ""
  ].join("\n"));
  await chmod(file, 0o755);
}

function publicationPackage(): NpmPublicationPackage {
  return {
    artifactTarget: "launcher",
    name: RELEASE_LAUNCHER_PACKAGE,
    version: VERSION,
    tarballPath: "/tmp/launcher.tgz",
    sha256: "a".repeat(64),
    integrity: `sha512-${Buffer.alloc(64, 1).toString("base64")}`
  };
}

function provenanceAudit(expected: NpmPublicationPackage): unknown {
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    predicateType: "https://slsa.dev/provenance/v1",
    subject: [{
      name: `pkg:npm/%401667-ai/cli@${VERSION}`,
      digest: { sha512: "01".repeat(64) }
    }],
    predicate: {
      buildDefinition: {
        buildType: "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
        externalParameters: {
          workflow: {
            path: ".github/workflows/release-npm.yml",
            repository: "https://github.com/1667-ai/1667",
            ref: SOURCE_REF
          }
        },
        resolvedDependencies: [{
          uri: `git+https://github.com/1667-ai/1667@${SOURCE_REF}`,
          digest: { gitCommit: COMMIT }
        }]
      },
      runDetails: {
        builder: { id: "https://github.com/actions/runner/github-hosted" }
      }
    }
  };
  return {
    invalid: [],
    missing: [],
    verified: [{
      name: expected.name,
      version: expected.version,
      attestationBundles: [{
        predicateType: "https://slsa.dev/provenance/v1",
        bundle: {
          verificationMaterial: {
            certificate: { rawBytes: PROVENANCE_CERTIFICATE }
          },
          dsseEnvelope: {
            payload: Buffer.from(JSON.stringify(statement)).toString("base64")
          }
        }
      }]
    }]
  };
}

/**
 * npm performs its Trusted Publishing exchange inside `npm publish` and nowhere
 * else, so the dist-tag a version lands on cannot be moved afterwards. The tag
 * has to be right at publish, and the rule that picks it is the version itself.
 */
test("a prerelease publishes to beta and a release publishes to latest", () => {
  assert.equal(npmDistTagForVersion("0.2.1"), "latest");
  assert.equal(npmDistTagForVersion("1.0.0"), "latest");
  assert.equal(npmDistTagForVersion("0.3.0-rc.1"), "beta");
  assert.equal(npmDistTagForVersion("1.0.0-beta.7"), "beta");
});
