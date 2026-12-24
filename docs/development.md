---
summary: Diagnostics, development gates, the synthetic vault, repository layout, and stable names
read_when:
  - troubleshooting an internal error
  - running development or CI gates
  - changing repository structure or a stable name
  - changing the Continue or Retake prompt plan
  - building test data or a benchmark project
---

# Development reference

## Open Loom reader

The `vendor/1667-ai-openloom-0.1.0-dev.tgz` file contains the
[Open Loom TypeScript SDK](https://github.com/1667-ai/openloom/tree/b1ab9237654ae238920b2758f7fc97d91659e3fe/typescript).
The package lock file gives the archive checksum.
To build the archive, use `npm ci` in the `typescript` directory at that revision.
Then use `npm pack`. The package includes the compiled validators.

## Troubleshoot internal errors

1667 shows a bounded diagnostic for unexpected embedded and HTTP backend
errors. The diagnostic includes the error name, the error message, and
a short cause chain. It does not include a stack or a provider response body.

After 1667 saves the detailed diagnostic, the error also includes an `err_…`
reference. Use that reference to find the entry in the private machine-tier
log:

- macOS: `~/Library/Application Support/1667/State/log/1667.log`
- Linux: `$XDG_STATE_HOME/1667/log/1667.log`, or
  `~/.local/state/1667/log/1667.log` when unset
- Windows: `%LOCALAPPDATA%\1667\State\log\1667.log`

If 1667 cannot write the log, it omits the reference. It also prints a safe
warning to stderr.

Add `--print-logs` to print new diagnostics to stderr:

```sh
1667 --print-logs
```

The error message and the log can contain local paths and exception messages.
1667 omits provider request and response bodies from both outputs. The log can
also contain a stack. 1667 resets the active log before it exceeds 5 MiB.
Inspect the output before you share it.

1667 also saves a diagnostic when the embedded backend stops unexpectedly.
The host-state fields contain operation names and numeric stream progress.
These fields do not contain request input or streamed text.

## Development gates

Run the backend gates from the repository root:

```sh
npm run typecheck      # Check JSON Schema and TypeScript
npm test               # Run backend runtime tests
npm run schema:write   # Regenerate schema files
```

Run the TUI gates from `tui/`:

```sh
bun run typecheck
bun run test
```

Run the CLI gates from `cli/`:

```sh
bun run typecheck
bun run test
bun run build:standalone
```

Run the frame performance gate from `tui/`.

```sh
bun bench/perf.ts
```

CI runs the full test suites in parallel jobs on Linux x64:

- The `static-checks` job checks the prompts and the types. It also runs the CLI
  tests.
- The three `runtime-tests` jobs divide the runtime tests.
- The `tui-tests` job runs the TUI tests.
- The three `web-ui` jobs divide the browser tests.

The `gate` job passes only when the `static-checks`, `runtime-tests`, and
`tui-tests` jobs pass. It does not include the `web-ui` jobs.
CI does not run the frame performance gate.

Run one third of the runtime tests from the repository root.
Use npm to supply the paths that the release tests need.

```sh
npm exec --offline --call="node --import tsx --import ./test/setup.ts --test --test-shard=1/3 test/*.test.ts"
```

To run the browser tests in two processes, use this command from `cli/`:

```sh
bun run test:web-ui --parallel=2
```

The `--parallel` option requires Bun 1.4.0 or later.

Each package job builds and tests the standalone executable on its target platform.
CI does not build or test macOS x64, because the release does not publish that target.
CI runs the macOS arm64 job for pull requests and manual runs.
After a merge, CI does not repeat that job on `main`.
The Linux x64 job also tests file system identity on Btrfs and ext4.
The Linux and macOS arm64 jobs test file access, locks, images, installation, and upgrades.
The macOS arm64 job also tests the clipboard.
The Windows x64 job tests the PowerShell Installer, upgrades, the clipboard, and the npm package.

On native macOS arm64, the local CI script runs the root build, root tests, TUI
type check, TUI tests, CLI type check, CLI tests, and the standalone build. The
script runs the root tests, TUI tests, and CLI tests in Docker for Linux arm64
and Linux x64. The local script does not build Linux standalone candidates. It
does not test macOS x64 or Windows x64.

```sh
scripts/ci-local.sh
scripts/ci-local.sh --status
```

`--status` also publishes a commit status. A complete successful run records a
pass for the exact commit.

The Linux tests use Docker. These tests include the Linux-only loopback
ownership tests.

Use the optional pre-push hook only after a complete local run:

```sh
git config core.hooksPath .githooks
```

See [the CI workflow](../.github/workflows/ci.yml).

Set `AI_1667_TUI_PROFILE=1` to collect frame diagnostics. After terminal
restoration, 1667 writes one JSON report to standard error.

Before you change the Continue or Retake prompt plan, read the [Gemma prompt
quality gate](prompt-quality-gate.md). The gate defines the frozen fixture, the
paired v0.8.0 replay, the blind scoring record, and the committed evidence
contract.

## Build the synthetic vault

The synthetic vault is a test project. Use it for tests, benchmarks, and bug
reproduction. Do not use the stories of a real writer as test data.

The repository does not contain the built vault. It contains the synthetic
corpus and the builder in `test/fixtures/synthetic-vault/`. The builder writes
the current story format, so a new build always agrees with the product.

| Path | Contents |
| --- | --- |
| `corpus/` | The synthetic corpus: one gzipped JSON tree for each generated story |
| `build-synthetic-vault.ts` | The builder |
| `build-edge-stories.ts` | The edge-case stories |
| `verify-synthetic-vault.ts` | A script that loads each story and prints the load time |
| `generator/` | The manual tool that makes the synthetic corpus |

To build the full vault, give a directory that does not exist or that is
empty:

```sh
npm run fixture:synthetic-vault -- --data <directory> --report <file>
```

The full build takes approximately 17 minutes. It makes 10 generated stories,
approximately 320 edge-case stories, and the starter stories. The largest
generated story has 16,834 story parts.

| Option | Effect |
| --- | --- |
| `--small` | Make only the edge-case stories, at the small scale |
| `--seal --passphrase-file <file>` | Seal the vault after the build. The file contains the Vault Password |
| `--report <file>` | Write a JSON report of each edge case and its result |
| `--corpus <directory>` | Use a different synthetic corpus |

Each edge case goes through the StoryService command that a writer action
uses. The report shows which edge cases 1667 accepts and which edge cases 1667
rejects. A rejected edge case is not a build failure. The builder stops with a
nonzero exit code only when a generated story fails.

The small scale keeps each edge-case story and each limit case. It makes the
repeated steps in one change, and it makes the largest stories smaller. A small
build takes less than one minute.

`test/synthetic-vault.integration.test.ts` makes a small vault and seals it.
Then the test opens the vault, loads each story, and adds a story part to each
story. `npm test` runs this test.

To print the load time of each story in a built vault:

```sh
node --import tsx test/fixtures/synthetic-vault/verify-synthetic-vault.ts --data <directory> --passphrase-file <file>
```

### Make a new synthetic corpus

The generator sends requests to Claude Haiku 5.5. It is a manual tool, and CI
does not run it. Make a new synthetic corpus only when you change a story
shape in `generator/story-specs.mjs`.

1. Set `ANTHROPIC_API_KEY`, or sign in with `ant auth login`.
2. Go to `test/fixtures/synthetic-vault/generator/`.
3. Install the generator dependencies:

   ```sh
   npm ci
   ```

4. Make the synthetic corpus:

   ```sh
   node generate-corpus.mjs --concurrency 32
   ```

5. Commit the changed files in `corpus/`.

The last full run cost USD 2.89. The generator keeps each answer in
`generator/cache/`, so a second run sends only the requests that did not
complete. Git ignores that directory. `--offline` writes placeholder text in
the same story shapes, and it sends no requests.

## Repository layout

| Path | Contents |
| --- | --- |
| `cli/` | The `1667` executable: argument dispatch, subcommands, and the standalone build |
| `tui/` | Terminal UI, and its Bun workspace |
| `client/` | Shared client interfaces, response decoders, and transport adapters |
| `host/` | Embedded worker ownership and shared launcher operations |
| `server/` | Backend storage, generation, providers, worker, and HTTP adapters |
| `shared/` | Types and policies shared by the TUI and backend |
| `schema/` | Generated JSON Schema files |
| `scripts/` | CI, release, schema, and demo-recording tools |
| `test/` | Node.js tests for the backend runtime |
| `docs/` | Release instructions and technical design notes |
| `release/npm/` | Launcher source for the npm packages |

## Embedded runtime

The embedded backend supports Bun workers and Node.js worker threads.
`host/worker-transport.ts` selects the worker adapter. Both adapters use the
same worker protocol. Node.js uses Koffi for native file locks and platform
privacy checks. The Bun executable keeps its Bun native interface.

A catalog response cannot update the held version of an open story. A failed
generation also keeps that version. The next edit can report a revision
conflict. The client must adopt a new story payload before it can edit the
newer story state.

## Record the product demo

`scripts/render-demo.sh` records the real product through its demo fixture and
writes four artifacts to `demo-out/`, which is not committed:

| Artifact | Consumer |
| --- | --- |
| `1667-demo.mp4` | The homepage video |
| `1667-demo-poster.png` | The homepage poster frame |
| `1667-web-demo.mp4` | The web half of the README hero |
| `demo.gif` | The README hero at the top of this repository |

The script records the TUI with VHS. `scripts/demo.tape` holds that flow.
`test/demo-tape.test.ts` holds the tape to that flow and to its capture
geometry. The homepage uses only this recording.

Then `scripts/record-web-demo.ts` records `1667 web --demo` in Chrome with
`playwright-core`. It types a direction, waits for the streamed part, and opens
the map. It captures 1280x720 frames, the same size as the VHS recording.

The GIF shows the TUI recording for 17.5 seconds, then the web recording. A
fade of half a second joins the two.

The script needs `vhs`, `ffmpeg`, Bun, Chrome, and `python3` with Pillow.
`AI_1667_WEB_UI_CHROME` sets the Chrome executable, as for the browser tests.
Run the script on a computer that has no other load. Under load, the TUI can
read a typed key before the composer opens, and VHS then stops with a timeout.

The GIF is framed with the same terminal chrome the homepage puts around every
panel: three dots, a title, a status, over a hairline border. The site draws
that in CSS, which a GIF in Markdown cannot use, so `scripts/demo-chrome.py`
draws it into an image that each recording is composited onto. Each half has
its own title. The colours are copied from the homepage's design tokens and the
test asserts them, because nothing else connects the two. `DEMO_FONT` overrides
the Berkeley Mono path.

The GIF is served from 1667.ai rather than committed here. The README embeds an
absolute URL because npmjs.com renders the same README for `@1667-ai/cli` and
drops relative image paths. The name carries a revision. Publish each new
recording with the next number, and move the README link. GitHub's camo proxy
caches these images long enough that overwriting one in place does not reach
readers.

Publishing a new recording means copying the GIF into the homepage repository's
`public/`, adding its `_headers` rule, deploying, then updating the README link
here.

The homepage measured chapter timestamps against this recording and samples
pixels at them, so changing the tape's pacing fails a test in that repository.

## Stable names

The names in this table are public contracts. Do not change a name without a
compatible migration.

| Name | Purpose |
| --- | --- |
| `AI_1667_DATA` | Select an explicit project root for embedded mode |
| `AI_1667_STATE` | Select an absolute machine-tier directory |
| `AI_1667_URL` | Select the base URL of a loopback 1667 HTTP backend |
| `AI_1667_NO_UPDATE_CHECK` | Set to `1` to disable background update checks |
| `AI_1667_TUI_PROFILE` | Set to `1` to write a frame profile at exit |

## Development command options

`1667 --help` gives the commands and the options a writer uses. These options
are for development, so the help page names this file instead.

| Option | Effect |
| --- | --- |
| `--demo` | Use the in-memory lantern keeper fixture |
| `web --demo` | Serve the web UI over the same fixture, in the browser tab |
| `--embedded` | Use the embedded backend; this is the default |
| `--diagnostic` | Print read-only startup and project resolution JSON |
| `--print-logs` | Also print unexpected embedded backend errors to stderr |
| `--render-once` | Print one deterministic frame and exit |
| `--size <WxH>` | Set the `--render-once` dimensions; the default is 120x36 |
| `--keys <sequence>` | Send keys through the app before `--render-once` |
| `--debug-density` | Give the demo focus part 20 takes |

Use `1667 serve --legacy-v1 --data <path> [--print-logs]` to run the legacy
backend. This mode is for Linux only, and it refuses `--port`.
