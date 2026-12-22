import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseJsonRejectingDuplicateKeys } from "../shared/strict-json.js";
import {
  BUILT_ARTIFACT_TARGETS,
  PUBLISHED_PLATFORM_PACKAGES,
  RELEASE_LAUNCHER_PACKAGE,
  RELEASE_TARGETS,
  releaseTargetForArtifact,
  type BuiltArtifactTarget
} from "../shared/release-targets.js";
import {
  createReleaseLauncherManifest,
  RELEASE_PACKAGE_LICENSE_FILE_DIGESTS
} from "../scripts/release-package-manifests.js";
import {
  MAX_RELEASE_SBOM_BYTES,
  validateReleaseTarballInspection
} from "../scripts/release-package-policy.js";
import { RELEASE_NOTICE_ATTRIBUTION } from "./release-sbom-fixture.js";
import {
  RELEASE_BUN_RUNTIME,
  RELEASE_SBOM_EXCLUDED_PACKAGES,
  releaseBundledComponents,
  releaseInventoriedPackageNames,
  releaseLockfilePackageNames,
  type ReleaseComponentSources
} from "../scripts/release-sbom-components.js";
import {
  launcherSbomDocument,
  platformSbomDocument,
  spdxTimestamp,
  type SpdxDocument,
  type SpdxPackage
} from "../scripts/release-sbom-document.js";
import {
  createReleaseSboms,
  releaseSbomForPackage,
  type ReleaseSbom
} from "../scripts/release-sbom.js";
import {
  createReleaseSbomSource,
  type ReleaseSbomSource
} from "../scripts/release-sbom-source.js";
import {
  createSpdxValidator,
  loadSpdxSchema,
  SPDX_SCHEMA_SHA256,
  spdxSchemaPath
} from "../scripts/release-sbom-schema.js";

const REPOSITORY_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SOURCE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BUILD_TIMESTAMP = "2026-07-23T10:20:30.000Z";

const source = createReleaseSbomSource({
  productVersion: "3.0.0",
  sourceCommit: SOURCE_COMMIT,
  tagName: "v3.0.0",
  buildTimestamp: BUILD_TIMESTAMP,
  noticeText: readFileSync(path.join(REPOSITORY_ROOT, "NOTICE"), "utf8")
});

/** The real repository lockfiles: the only two dependency sources involved. */
function repositorySources(): ReleaseComponentSources {
  return {
    npmLockfile: parseJsonRejectingDuplicateKeys(
      readFileSync(path.join(REPOSITORY_ROOT, "package-lock.json"), "utf8")
    ),
    bunLockfile: readFileSync(path.join(REPOSITORY_ROOT, "tui", "bun.lockb"))
  };
}

function packageNames(document: SpdxDocument): readonly string[] {
  return document.packages.map((entry) => entry.name).sort();
}

function packageNamed(document: SpdxDocument, name: string): SpdxPackage {
  const found = document.packages.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`${document.name} does not list ${name}`);
  return found;
}

/** The one machine-readable identifier a consumer matches on. */
function purlOf(document: SpdxDocument, name: string): string {
  const refs = packageNamed(document, name).externalRefs ?? [];
  assert.equal(refs.length, 1, `${name} must carry exactly one external reference`);
  const ref = refs[0];
  if (ref === undefined) throw new Error(`${name} carries no external reference`);
  assert.equal(ref.referenceCategory, "PACKAGE-MANAGER");
  assert.equal(ref.referenceType, "purl");
  return ref.referenceLocator;
}

function platformSbom(set: ReturnType<typeof createReleaseSboms>, target: string): ReleaseSbom {
  const found = set.platforms.find((entry) => entry.artifactTarget === target);
  if (found === undefined) throw new Error(`no SBOM for ${target}`);
  return found;
}

function relationshipExists(
  document: SpdxDocument,
  fromName: string,
  type: string,
  toName: string
): boolean {
  const from = packageNamed(document, fromName).SPDXID;
  const to = packageNamed(document, toName).SPDXID;
  return document.relationships.some((entry) => {
    return entry.spdxElementId === from
      && entry.relationshipType === type
      && entry.relatedSpdxElement === to;
  });
}

test("release SBOM generation is byte-for-byte deterministic", () => {
  const first = createReleaseSboms(source, repositorySources());
  const second = createReleaseSboms(source, repositorySources());
  const flatten = (set: ReturnType<typeof createReleaseSboms>): readonly ReleaseSbom[] => {
    return [set.launcher, ...set.platforms];
  };
  const left = flatten(first);
  const right = flatten(second);
  // One document per staged package: every built platform, plus the launcher.
  assert.equal(left.length, BUILT_ARTIFACT_TARGETS.length + 1);
  for (const [index, sbom] of left.entries()) {
    const other = right[index];
    if (other === undefined) throw new Error("regeneration produced fewer documents");
    assert.equal(sbom.packageName, other.packageName);
    assert.equal(sbom.text, other.text);
    assert.equal(sbom.sha256, other.sha256);
    assert.equal(sbom.sha256, createHash("sha256").update(sbom.text, "utf8").digest("hex"));
  }
  const digests = new Set(left.map((sbom) => sbom.sha256));
  assert.equal(digests.size, left.length, "no document may be a copy of another");
});

test("release SBOM generation rejects authorization evidence", () => {
  const authorizationEvidence = {
    ...source,
    tagSignature: "verified"
  } as unknown as ReleaseSbomSource;
  const sources = repositorySources();
  const components = releaseBundledComponents(sources, "linux-x64");
  for (const generate of [
    () => createReleaseSboms(authorizationEvidence, sources),
    () => launcherSbomDocument(authorizationEvidence),
    () => platformSbomDocument(authorizationEvidence, "linux-x64", components)
  ]) {
    assert.throws(generate, /Release SBOM source has unknown or missing fields/u);
  }
});

test("release SBOM generation rejects a non-SemVer product version", () => {
  assert.throws(
    () => createReleaseSboms(
      { ...source, productVersion: "3.0" },
      repositorySources()
    ),
    /invalid product version/u
  );
});

test("release SBOM generation rejects a noncanonical source commit", () => {
  assert.throws(
    () => createReleaseSboms(
      { ...source, sourceCommit: SOURCE_COMMIT.toUpperCase() },
      repositorySources()
    ),
    /invalid source commit/u
  );
});

test("release SBOM generation rejects a noncanonical build timestamp", () => {
  assert.throws(
    () => createReleaseSboms(
      { ...source, buildTimestamp: "2026-07-23T10:20:30Z" },
      repositorySources()
    ),
    /invalid build timestamp/u
  );
});

test("release SBOM generation rejects a tag that does not match the version", () => {
  assert.throws(
    () => createReleaseSboms(
      { ...source, tagName: "v3.0.1" },
      repositorySources()
    ),
    /tag does not match/u
  );
});

test("release SBOM generation rejects a coercible non-string source field", () => {
  const coercibleCommit = {
    toString: () => SOURCE_COMMIT
  } as unknown as string;
  assert.throws(
    () => createReleaseSboms(
      { ...source, sourceCommit: coercibleCommit },
      repositorySources()
    ),
    /sourceCommit must be a non-empty string/u
  );
});

test("one release SBOM set snapshots getter-backed source facts once", () => {
  let sourceCommitReads = 0;
  const getterBackedSource = {
    ...source,
    get sourceCommit(): string {
      sourceCommitReads += 1;
      return sourceCommitReads === 1 ? SOURCE_COMMIT : "f".repeat(40);
    }
  };
  const set = createReleaseSboms(getterBackedSource, repositorySources());
  assert.equal(sourceCommitReads, 1);
  for (const sbom of [set.launcher, ...set.platforms]) {
    assert.match(sbom.document.documentNamespace, new RegExp(`${SOURCE_COMMIT}$`, "u"));
    assert.equal(
      packageNamed(sbom.document, "1667").downloadLocation,
      `git+https://github.com/1667-ai/1667.git@${SOURCE_COMMIT}`
    );
  }
});

test("release SBOM documents carry no time source but the release build timestamp", () => {
  const set = createReleaseSboms(source, repositorySources());
  const expected = spdxTimestamp(BUILD_TIMESTAMP);
  assert.equal(expected, "2026-07-23T10:20:30Z");
  for (const sbom of [set.launcher, ...set.platforms]) {
    assert.equal(sbom.document.creationInfo.created, expected);
    const timestamps = sbom.text.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/gu) ?? [];
    assert.ok(timestamps.length > 0);
    for (const stamp of timestamps) assert.equal(`${stamp}Z`, expected);
    assert.doesNotMatch(sbom.text, /urn:uuid/u);
  }
});

test("every release SBOM validates against the vendored SPDX 2.3 schema", () => {
  const digest = createHash("sha256").update(readFileSync(spdxSchemaPath())).digest("hex");
  assert.equal(digest, SPDX_SCHEMA_SHA256);
  const schema = loadSpdxSchema();
  assert.equal(schema["$id"], "http://spdx.org/rdf/terms/2.3");
  const validate = createSpdxValidator();
  const set = createReleaseSboms(source, repositorySources());
  for (const sbom of [set.launcher, ...set.platforms]) {
    validate(parseJsonRejectingDuplicateKeys(sbom.text));
    assert.equal(sbom.document.spdxVersion, "SPDX-2.3");
    assert.equal(sbom.document.dataLicense, "CC0-1.0");
  }
  assert.throws(() => validate({ spdxVersion: "SPDX-2.3" }), /not a valid SPDX 2.3 document/u);
});

test("a platform SBOM names the product, the embedded runtime and every bundled dependency", () => {
  const set = createReleaseSboms(source, repositorySources());
  const document = platformSbom(set, "linux-x64").document;
  assert.deepEqual(packageNames(document), [
    "1667",
    "@1667-ai/openloom",
    "@anthropic-ai/sdk",
    "@earendil-works/pi-ai",
    "@opentui/core",
    "@opentui/core-linux-x64",
    "@opentui/core-linux-x64-musl",
    "@silvia-odwyer/photon-node",
    "@stablelib/base64",
    "ajv",
    "ajv-formats",
    "bun",
    "detect-libc",
    "fast-deep-equal",
    "fast-sha256",
    "jsonc-parser",
    "msgpackr",
    "msgpackr-extract",
    "node-gyp-build-optional-packages",
    "partial-json",
    "react",
    "react-dom",
    "scheduler",
    "standardwebhooks",
    "tiktoken",
    "typebox",
    "web-tree-sitter"
  ]);

  const reader = packageNamed(document, "@1667-ai/openloom");
  const archive = "vendor/1667-ai-openloom-0.1.0-dev.tgz";
  assert.equal(reader.downloadLocation, `https://raw.githubusercontent.com/1667-ai/1667/${SOURCE_COMMIT}/${archive}`);
  const checksum = createHash("sha512").update(readFileSync(path.join(REPOSITORY_ROOT, archive))).digest("hex");
  assert.deepEqual(reader.checksums, [{ algorithm: "SHA512", checksumValue: checksum }]);
  const product = packageNamed(document, "1667");
  assert.equal(product.versionInfo, "3.0.0");
  assert.equal(product.licenseDeclared, "Apache-2.0");
  assert.equal(product.packageFileName, "bin/1667");
  assert.deepEqual(document.documentDescribes, [product.SPDXID]);

  const runtime = packageNamed(document, "bun");
  assert.equal(runtime.versionInfo, "1.4.0");
  assert.equal(runtime.licenseDeclared, "MIT");

  const expected = new Map([
    ["@anthropic-ai/sdk", ["0.124.0", "MIT",
      "70de4ef22f545711de3900338ff5e3b215971bc2a289b243c3d386a47d99fde4"
      + "779ff441c5da0bc4324e71fa80256be368c0c57c74c1003534e21591255903c8"]],
    ["@earendil-works/pi-ai", ["0.87.1", "MIT",
      "5ffdcf7d00679e879574ef42bfccc782150c825ce580d65818dce83e76d1a069"
      + "c7977470dd3940d94292501ec144750ec4caf21d761af1d9e359995b46178364"]],
    ["@stablelib/base64", ["1.0.1", "MIT",
      "d5b9cf42a4b14ae737222e8c841caca160a0e7c8fdeda523b82499ac64a60f13"
      + "6ab72b488b493cbad51e9c0c1364de15e665d7606b15508f73781ab2fa304e49"]],
    ["detect-libc", ["2.1.2", "Apache-2.0",
      "06d8f604e38ef37a375b21f9f5ef0c817b3111055c6ab9143a9118aee6c1d2e"
      + "af09cdd74c90dfae2bb22072535d67665a966199b4e62fe87fb8a8e26ce2841b5"]],
    ["msgpackr-extract", ["3.0.4", "MIT",
      "e2498efcc77250890b22f4cfafc5472e297802da0a2289e258f204939f820f2d"
      + "319d60bce1ace14859ae27b3f165db18b623f9904790b0e44054878c8314fe1f"]],
    ["node-gyp-build-optional-packages", ["5.2.2", "MIT",
      "b3ec3eac15a7a533304856da134517b11960ee15381637a4294e1ec808a1e53f"
      + "2726e3594f59cdb2c917a7199ea922bd53390197a5204659ca73c873f0812a3b"]],
    ["fast-sha256", ["1.3.0", "Unlicense",
      "9f5d5118ffe5ad610523f6d677280bc6123ea557a8d59608570bef3e45bb6b39"
      + "7facecbe1771d8459d8ae73784f669a4850a69caff6c405c7424cf5469b9e93d"]],
    ["partial-json", ["0.1.7", "MIT",
      "363bffe7d8476a891bfe14548dc7b71ddbf5db077ad0cb4cf59e4e9669fe9de8"
      + "5ed100c0b11b516c93ef27467dd53bac1744ae65122f9ccf92e25e8420ff2578"]],
    ["react", ["19.3.0", "MIT",
      "13c2d471bb415addb46db9766281dfc7864305dc554df38ab42667f5c0d22789"
      + "7afe7ba8029729201723e3bb76c19a155fc836647b8c1db892860091d53e52a2"]],
    ["react-dom", ["19.3.0", "MIT",
      "24393c76089fe753a31680c4ef4f8e4fd202c98afeebd1e59a284dc29d7e36c7"
      + "db9dadede6c22209af59264b43990e3fd5bfeb9f6ea1200476b985c332be6bd1"]],
    ["scheduler", ["0.28.0", "MIT",
      "8eea2b7c2988908c3cb53fa9e415d29ba3c98d017fc9c11898acb3511088b7f4"
      + "5a64884bf8fba56d0f58bb6cf51dd3890dda834e5c40d7ec4a0661d726c73303"]],
    ["standardwebhooks", ["1.1.1", "MIT",
      "6c26d7f5913216458fb11cfb065dcdb90509a219b01927afff286beef85a18f9"
      + "5ce007c8aeca4845ae9c3d306e23522d9ab4c327877f4b6842b1f7b8faf4069d"]],
    ["typebox", ["1.3.27", "MIT",
      "ceefa3735a5ccb85223538718a452bdfa7f44726e4f4f11e0a0fcd13a69d796a"
      + "ff48ab1d34ee04cd91d844396fd9809501f8f739dab7744492a3f8cdca8057cc"]],
    ["tiktoken", ["1.0.22", "MIT",
      "3cabf2d6b545d5189b7c5dc99570523f426b730daeab7c977607045ed293627d"
      + "d027f7014411c39eb2798c7932f8c10d67a0c83f0354196a64571fbb8e80a934"]],
    ["msgpackr", ["2.0.5", "MIT",
      "71e7f4e47fdd498a4ba6aa77b23feac99879be151809a96768b3bb8f5c8e9a9b"
      + "11d32fd7c0b56d2bbaf9827f94fc5ec24c47cca307068655102432dc2dfee370"]],
    ["@opentui/core", ["0.4.5", "MIT",
      "26c8114cf900e9ef95c66ba6c5a8ba48494e4a545091bccd2879427de9a502b4"
      + "622e17c2d4867d457268d901f8c52bbeb8139600cf74bacb3bdffa4f9647448a"]],
    ["@opentui/core-linux-x64", ["0.4.5", "MIT",
      "48dcae428c4c288d6fb89860c52496f7a69d58ce8ba859764a84b718ce2d19e9"
      + "de18e6a75551b6634e8fbe5cad5ef17870a8a4f7bb74aea9153117ad98eb3ddf"]],
    ["web-tree-sitter", ["0.25.10", "MIT",
      "634f6c178e3fd775ef8152a03b670d0f0e6b1a4eacdba320a193d72c44af3177"
      + "9e7c17fb8baffbdde16eaeb7b422c4d6e84d7863402b2338543268e873bc72cc"]]
  ]);
  for (const [name, [version, license, sha512]] of expected) {
    const entry = packageNamed(document, name);
    assert.equal(entry.versionInfo, version);
    assert.equal(entry.licenseConcluded, license);
    assert.equal(entry.licenseDeclared, license);
    assert.deepEqual(entry.checksums, [{ algorithm: "SHA512", checksumValue: sha512 }]);
    assert.equal(entry.downloadLocation.startsWith("https://registry.npmjs.org/"), true);
  }
});

test("each product SBOM carries the current notice attribution", () => {
  const set = createReleaseSboms(source, repositorySources());
  const notice = readFileSync(path.join(REPOSITORY_ROOT, "NOTICE"), "utf8");
  for (const sbom of [set.launcher, ...set.platforms]) {
    const product = packageNamed(sbom.document, "1667");
    assert.deepEqual(product.attributionTexts, [notice]);
    const parsed = parseJsonRejectingDuplicateKeys(sbom.text) as {
      packages: { name: string; attributionTexts?: string[] }[];
    };
    assert.deepEqual(
      parsed.packages.find((entry) => entry.name === "1667")?.attributionTexts,
      [notice]
    );
  }
});

test("every component carries a canonical package URL", () => {
  const set = createReleaseSboms(source, repositorySources());
  const platform = platformSbom(set, "linux-x64").document;

  // An npm scope is the purl namespace: `@` percent-encoded, `/` left literal.
  // Encoding the separator instead yields a locator no vulnerability or licence
  // database indexes, so every scoped component would silently match nothing.
  assert.equal(purlOf(platform, "@opentui/core"), "pkg:npm/%40opentui/core@0.4.5");
  assert.equal(
    purlOf(platform, "@opentui/core-linux-x64-musl"),
    "pkg:npm/%40opentui/core-linux-x64-musl@0.4.5"
  );
  assert.equal(purlOf(platform, "tiktoken"), "pkg:npm/tiktoken@1.0.22");
  assert.equal(purlOf(platform, "web-tree-sitter"), "pkg:npm/web-tree-sitter@0.25.10");
  assert.equal(purlOf(platform, "bun"), "pkg:github/oven-sh/bun@bun-v1.4.0");

  const launcher = releaseSbomForPackage(set, RELEASE_LAUNCHER_PACKAGE).document;
  assert.equal(purlOf(launcher, "@1667-ai/linux-x64"), "pkg:npm/%401667-ai/linux-x64@3.0.0");
  assert.equal(purlOf(launcher, "@1667-ai/darwin-arm64"), "pkg:npm/%401667-ai/darwin-arm64@3.0.0");

  // The described product needs a locator too. Without one the document names
  // every dependency a scanner can resolve and omits the one it is issued for,
  // so nothing matches the release back to the package it ships as.
  for (const sbom of [set.launcher, ...set.platforms]) {
    assert.equal(
      purlOf(sbom.document, "1667"),
      `pkg:npm/%40${sbom.packageName.slice("@".length)}@3.0.0`,
      `${sbom.packageName} does not identify itself`
    );
  }

  for (const sbom of [set.launcher, ...set.platforms]) {
    for (const entry of sbom.document.packages) {
      for (const ref of entry.externalRefs ?? []) {
        assert.doesNotMatch(
          ref.referenceLocator,
          /%2[Ff]/u,
          `${entry.name} percent-encodes its scope separator`
        );
      }
    }
  }
});

test("the product's download location puts the commit in the SPDX revision slot", () => {
  const set = createReleaseSboms(source, repositorySources());
  // `<vcs>+<transport>://<host>/<path>[@<revision>][#<sub_path>]`: after `#`
  // the commit would name a path inside the checkout, not the revision.
  const expected = `git+https://github.com/1667-ai/1667.git@${SOURCE_COMMIT}`;
  for (const sbom of [set.launcher, ...set.platforms]) {
    assert.equal(packageNamed(sbom.document, "1667").downloadLocation, expected);
    assert.doesNotMatch(sbom.text, /1667\.git#/u);
  }
});

test("a platform SBOM relates the product to the runtime and to what pulls each dependency in", () => {
  const set = createReleaseSboms(source, repositorySources());
  const document = platformSbom(set, "linux-x64").document;
  const product = packageNamed(document, "1667").SPDXID;
  assert.ok(document.relationships.some((entry) => {
    return entry.spdxElementId === "SPDXRef-DOCUMENT"
      && entry.relationshipType === "DESCRIBES"
      && entry.relatedSpdxElement === product;
  }));
  for (const name of [
    "bun",
    "typebox",
    "detect-libc",
    "tiktoken",
    "msgpackr",
    "msgpackr-extract",
    "node-gyp-build-optional-packages",
    "@opentui/core",
    "@opentui/core-linux-x64",
    "@opentui/core-linux-x64-musl",
    "web-tree-sitter"
  ]) {
    assert.ok(
      relationshipExists(document, "1667", "CONTAINS", name),
      `1667 must contain ${name}`
    );
  }
  for (const name of ["tiktoken", "msgpackr", "@opentui/core"]) {
    assert.ok(relationshipExists(document, "1667", "DEPENDS_ON", name));
  }
  assert.ok(relationshipExists(document, "@earendil-works/pi-ai", "DEPENDS_ON", "typebox"));
  assert.ok(relationshipExists(document, "msgpackr", "DEPENDS_ON", "msgpackr-extract"));
  assert.ok(
    relationshipExists(
      document,
      "msgpackr-extract",
      "DEPENDS_ON",
      "node-gyp-build-optional-packages"
    )
  );
  assert.ok(
    relationshipExists(
      document,
      "node-gyp-build-optional-packages",
      "DEPENDS_ON",
      "detect-libc"
    )
  );
  for (const name of [
    "@opentui/core-linux-x64",
    "@opentui/core-linux-x64-musl",
    "web-tree-sitter"
  ]) {
    assert.ok(
      relationshipExists(document, "@opentui/core", "DEPENDS_ON", name),
      `@opentui/core must depend on ${name}`
    );
  }
  assert.equal(relationshipExists(document, "1667", "DEPENDS_ON", "web-tree-sitter"), false);
});

test("each platform SBOM names only its own target's native library", () => {
  const set = createReleaseSboms(source, repositorySources());
  // Total over the target union, so restoring or adding a target fails to
  // compile here rather than comparing against a silent undefined.
  const expected: Record<BuiltArtifactTarget, readonly string[]> = {
    "darwin-arm64": ["@opentui/core-darwin-arm64"],
    "darwin-x64": ["@opentui/core-darwin-x64"],
    "linux-arm64": ["@opentui/core-linux-arm64", "@opentui/core-linux-arm64-musl"],
    "linux-x64": ["@opentui/core-linux-x64", "@opentui/core-linux-x64-musl"],
    "windows-x64": ["@opentui/core-win32-x64"]
  };
  // Every built target, held or not: a platform document follows staging, and a
  // held target is staged and packed like any other. Narrowing this loop to the
  // published targets would leave the windows-x64 row above compared to nothing.
  for (const target of BUILT_ARTIFACT_TARGETS) {
    const sbom = platformSbom(set, target);
    assert.equal(sbom.packageName, releaseTargetForArtifact(target).packageName);
    const native = sbom.document.packages
      .map((entry) => entry.name)
      .filter((name) => name.startsWith("@opentui/core-"))
      .sort();
    assert.deepEqual(native, expected[target]);
    assert.equal(
      sbom.document.name,
      `${releaseTargetForArtifact(target).packageName}@3.0.0`
    );
  }
  // Publication is the other question, and the launcher's document is what
  // answers it: a held target has its own document and stays out of that list.
  const launcher = releaseSbomForPackage(set, RELEASE_LAUNCHER_PACKAGE).document;
  for (const descriptor of RELEASE_TARGETS) {
    if (descriptor.heldFromPublication === null) continue;
    assert.equal(
      releaseSbomForPackage(set, descriptor.packageName).artifactTarget,
      descriptor.artifactTarget
    );
    assert.equal(
      launcher.packages.some((entry) => entry.name === descriptor.packageName),
      false,
      `the launcher must not pin the held ${descriptor.packageName}`
    );
  }
});

test("the launcher SBOM is a different document, not a platform copy", () => {
  const set = createReleaseSboms(source, repositorySources());
  const launcher = releaseSbomForPackage(set, RELEASE_LAUNCHER_PACKAGE).document;
  assert.deepEqual(packageNames(launcher), ["1667", ...[...PUBLISHED_PLATFORM_PACKAGES].sort()]);
  assert.equal(packageNamed(launcher, "1667").packageFileName, "bin/1667.js");
  assert.match(launcher.comment, /embeds no language runtime and bundles no third-party code/u);
  for (const name of ["bun", "@opentui/core", "tiktoken"]) {
    assert.equal(
      launcher.packages.some((entry) => entry.name === name),
      false,
      `the launcher must not claim to ship ${name}`
    );
  }
  for (const packageName of PUBLISHED_PLATFORM_PACKAGES) {
    const entry = packageNamed(launcher, packageName);
    assert.equal(entry.versionInfo, "3.0.0");
    assert.equal(entry.licenseDeclared, "Apache-2.0");
    assert.equal(Object.hasOwn(entry, "checksums"), false);
    assert.ok(relationshipExists(launcher, packageName, "OPTIONAL_DEPENDENCY_OF", "1667"));
  }
  assert.equal(launcher.relationships.length, PUBLISHED_PLATFORM_PACKAGES.length + 1);

  const platform = platformSbom(set, "linux-x64").document;
  assert.notEqual(launcher.documentNamespace, platform.documentNamespace);
  const shared = packageNames(launcher).filter((name) => packageNames(platform).includes(name));
  assert.deepEqual(shared, ["1667"], "only the product is common to both documents");
});

/**
 * A launcher tarball whose `sbom.spdx.json` entry is the given size. Nothing
 * stages that file yet, so this fixture describes the entry the staging step
 * will produce; the only property assertable today is that the generator and
 * the entry policy enforce one and the same bound.
 */
function launcherInspectionWithSbomBytes(bytes: number): ReturnType<
  typeof validateReleaseTarballInspection
> {
  const digest = (label: string): string => {
    return createHash("sha256").update(label, "utf8").digest("hex");
  };
  return validateReleaseTarballInspection({
    packageJsonSha256: digest("package.json"),
    noticeAttribution: RELEASE_NOTICE_ATTRIBUTION,
    entries: [
      { path: "package", type: "directory", mode: 0o755, size: 0, sha256: null },
      { path: "package/bin", type: "directory", mode: 0o755, size: 0, sha256: null },
      {
        path: "package/package.json",
        type: "file",
        mode: 0o644,
        size: 512,
        sha256: digest("package.json")
      },
      {
        path: "package/bin/1667.js",
        type: "file",
        mode: 0o755,
        size: 8192,
        sha256: digest("launcher")
      },
      {
        path: "package/build-manifest.json",
        type: "file",
        mode: 0o644,
        size: 256,
        sha256: digest("build-manifest")
      },
      {
        path: "package/sbom.spdx.json",
        type: "file",
        mode: 0o644,
        size: bytes,
        sha256: digest("sbom")
      },
      {
        path: "package/LICENSE",
        type: "file",
        mode: 0o644,
        size: RELEASE_PACKAGE_LICENSE_FILE_DIGESTS.LICENSE.bytes,
        sha256: RELEASE_PACKAGE_LICENSE_FILE_DIGESTS.LICENSE.sha256
      },
      {
        path: "package/NOTICE",
        type: "file",
        mode: 0o644,
        size: RELEASE_PACKAGE_LICENSE_FILE_DIGESTS.NOTICE.bytes,
        sha256: RELEASE_PACKAGE_LICENSE_FILE_DIGESTS.NOTICE.sha256
      }
    ]
  }, createReleaseLauncherManifest("3.0.0"));
}

test("the generator and the staged-entry policy enforce the same size bound", () => {
  const set = createReleaseSboms(source, repositorySources());
  for (const entry of [set.launcher, ...set.platforms]) {
    assert.ok(entry.bytes > 0 && entry.bytes <= MAX_RELEASE_SBOM_BYTES);
    assert.equal(entry.bytes, Buffer.byteLength(entry.text, "utf8"));
  }
  const accepted = launcherInspectionWithSbomBytes(MAX_RELEASE_SBOM_BYTES);
  assert.equal(
    accepted.entries.find((entry) => entry.path === "package/sbom.spdx.json")?.size,
    MAX_RELEASE_SBOM_BYTES
  );
  assert.throws(
    () => launcherInspectionWithSbomBytes(MAX_RELEASE_SBOM_BYTES + 1),
    /package\/sbom\.spdx\.json exceeds its size bound/u
  );
});

/**
 * Every workflow that compiles an executable with `bun build --compile`.
 * `release-npm.yml` is the pin that compiles what a user downloads; `ci.yml`
 * is the pin that compiles what every change is tested against. Both must
 * install the same Bun, because one declared runtime goes into the SBOM
 * inside every archive.
 */
const BUN_COMPILING_WORKFLOWS = [
  "ci.yml",
  "release-npm.yml"
] as const;

/**
 * The Bun version the workflows install. `bun build --compile` embeds the
 * compiling toolchain's own runtime, so this pin — not the `engines` floor in
 * `tui/package.json` — is the fact that decides what the executable ships, and
 * the SBOM in each archive declares it to whoever downloads the archive.
 * Reading one workflow would let the other be bumped alone, and every archive
 * built by the bumped one would then ship an SPDX document naming a Bun it
 * does not embed: a false statement inside the bytes the attestation vouches
 * for, in the document whose purpose is a vulnerability lookup.
 */
function pinnedWorkflowBunVersion(): string {
  const pins: string[] = [];
  for (const file of BUN_COMPILING_WORKFLOWS) {
    const workflow = readFileSync(
      path.join(REPOSITORY_ROOT, ".github", "workflows", file),
      "utf8"
    );
    const found = [...workflow.matchAll(/^[ \t]*bun-version:[ \t]*(\S+)[ \t]*$/gmu)]
      .map((match) => match[1] as string);
    assert.ok(found.length > 0, `${file} pins no Bun version`);
    pins.push(...found);
  }
  const distinct = [...new Set(pins)];
  assert.equal(
    distinct.length,
    1,
    `${BUN_COMPILING_WORKFLOWS.join(" and ")} pin several Bun versions: ${distinct.join(", ")}`
  );
  const pinned = distinct[0];
  if (pinned === undefined) throw new Error("the workflows pin no Bun version");
  return pinned;
}

test("the pinned runtime and TUI inventory stay bound to the repository's own inputs", () => {
  const tuiManifest = parseJsonRejectingDuplicateKeys(
    readFileSync(path.join(REPOSITORY_ROOT, "tui", "package.json"), "utf8")
  ) as { engines: { bun: string }; dependencies: Record<string, string> };
  assert.equal(
    RELEASE_BUN_RUNTIME.version,
    pinnedWorkflowBunVersion(),
    "the declared runtime must be the version the release workflow installs"
  );
  assert.equal(RELEASE_BUN_RUNTIME.purl, `pkg:github/oven-sh/bun@bun-v${RELEASE_BUN_RUNTIME.version}`);
  assert.equal(
    RELEASE_BUN_RUNTIME.downloadLocation,
    `https://github.com/oven-sh/bun/releases/tag/bun-v${RELEASE_BUN_RUNTIME.version}`
  );
  assert.equal(tuiManifest.engines.bun, `>=${RELEASE_BUN_RUNTIME.version}`);

  const sources = repositorySources();
  const components = releaseBundledComponents(sources, "linux-x64");
  const core = components.find((entry) => entry.name === "@opentui/core");
  assert.ok(core !== undefined);
  assert.equal(core.version, tuiManifest.dependencies["@opentui/core"]);

  const lockfile = parseJsonRejectingDuplicateKeys(
    readFileSync(path.join(REPOSITORY_ROOT, "package-lock.json"), "utf8")
  ) as { packages: Record<string, { version: string; license: string; integrity: string }> };
  for (const name of ["tiktoken", "msgpackr"]) {
    const component = components.find((entry) => entry.name === name);
    const locked = lockfile.packages[`node_modules/${name}`];
    assert.ok(component !== undefined && locked !== undefined);
    assert.equal(component.version, locked.version);
    assert.equal(component.license, locked.license);
    assert.equal(
      component.sha512,
      Buffer.from(locked.integrity.slice("sha512-".length), "base64").toString("hex")
    );
  }
});

test("every pinned TUI digest is a digest tui/bun.lockb actually records", () => {
  const sources = repositorySources();
  const lockfile = Buffer.from(sources.bunLockfile);
  // The lockfile stores integrity as the 64 raw bytes of the digest, not as the
  // ASCII `sha512-<base64>` form npm writes. That is why the pins are checkable
  // at all, and why scanning for the ASCII form would find nothing.
  assert.equal(lockfile.includes(Buffer.from("sha512-", "utf8")), false);
  for (const target of BUILT_ARTIFACT_TARGETS) {
    for (const component of releaseBundledComponents(sources, target)) {
      if (!component.name.startsWith("@opentui/") && component.name !== "web-tree-sitter") continue;
      assert.equal(component.sha512.length, 128);
      assert.ok(
        lockfile.includes(Buffer.from(component.sha512, "hex")),
        `${component.name} pins a digest tui/bun.lockb does not record`
      );
    }
  }
});

test("an inventory the repository's lockfiles do not support is refused", () => {
  const sources = repositorySources();
  assert.throws(
    () => releaseBundledComponents(
      { npmLockfile: sources.npmLockfile, bunLockfile: Buffer.from("not a lockfile") },
      "linux-x64"
    ),
    /is not the version tui\/bun\.lockb resolves/u
  );
  // A lockfile that resolves every expected tarball but records none of the
  // pinned digests: the version binding passes and the digest binding refuses.
  const urlsOnly = Buffer.from([
    "https://registry.npmjs.org/@opentui/core/-/core-0.4.5.tgz",
    "https://registry.npmjs.org/web-tree-sitter/-/web-tree-sitter-0.25.10.tgz",
    "https://registry.npmjs.org/@opentui/core-linux-x64/-/core-linux-x64-0.4.5.tgz",
    "https://registry.npmjs.org/@opentui/core-linux-x64-musl/-/core-linux-x64-musl-0.4.5.tgz"
  ].join("\n"), "utf8");
  assert.throws(
    () => releaseBundledComponents(
      { npmLockfile: sources.npmLockfile, bunLockfile: urlsOnly },
      "linux-x64"
    ),
    /@opentui\/core@0\.4\.5 is not the digest tui\/bun\.lockb records/u
  );
  assert.throws(
    () => releaseBundledComponents(
      { npmLockfile: { packages: {} }, bunLockfile: sources.bunLockfile },
      "linux-x64"
    ),
    /has no node_modules\/@anthropic-ai\/sdk entry/u
  );
});

test("the inventory and its exclusions account for every package in both lockfiles", () => {
  const inventoried = new Set(releaseInventoriedPackageNames());
  const excluded = new Map(
    RELEASE_SBOM_EXCLUDED_PACKAGES.map((entry) => [entry.name, entry.reason])
  );
  assert.equal(excluded.size, RELEASE_SBOM_EXCLUDED_PACKAGES.length, "an exclusion is repeated");
  for (const [name, reason] of excluded) {
    assert.ok(reason.trim().length > 0, `${name} is excluded without a stated reason`);
    assert.equal(inventoried.has(name), false, `${name} is both inventoried and excluded`);
  }

  // The inventory is a whitelist, so on its own a newly bundled dependency
  // would be omitted from every document in silence. Requiring the two tables
  // to cover the lockfiles exactly turns that into a named failure, in both
  // directions: an addition is unaccounted for, a removal leaves a stale entry.
  const locked = new Set(releaseLockfilePackageNames(repositorySources()));
  for (const name of locked) {
    assert.ok(
      inventoried.has(name) || excluded.has(name),
      `${name} is in a lockfile but is neither inventoried nor explicitly excluded`
    );
  }
  for (const name of inventoried) {
    assert.ok(locked.has(name), `${name} is inventoried but neither lockfile records it`);
  }
  for (const name of excluded.keys()) {
    assert.ok(locked.has(name), `${name} is excluded but neither lockfile records it`);
  }
  assert.equal(locked.size, inventoried.size + excluded.size);
});

test("an empty inventory cannot be published as a well-formed document", () => {
  assert.throws(
    () => platformSbomDocument(source, "linux-x64", []),
    /would list no components/u
  );
});
