import path from "node:path";
import { createWorkerHost, type WorkerHost, type WorkerRecoveryWarning } from "../../host/worker-host.js";
import { createLocalModelService, type LocalModelService } from "../../host/local-model/service.js";
import { localFactProposalProject } from "../../host/fact-proposal-preference.js";
import {
  configureReadingPositionStore,
  flushReadingPositionPersist,
  markReadingPositionDirty,
  readReadingPositionsWithPending,
  readingPositionStoreFile
} from "../../host/reading-position-store.js";
import {
  startWebServer,
  type ReadingPositionsService,
  type WebServer,
  type WebServerOptions
} from "../../host/web-server.js";
import { startWebBridgeServer, type WebBridgeHub } from "../../host/web-bridge-server.js";
import { resolveMachineTierRoot } from "../../server/machine-tier.js";
import { formatBuildVersion } from "../../shared/build-identity.js";
import { terminalLineText } from "../../shared/terminal-text.js";
import { NO_UPDATE_NOTICE } from "../../shared/update-notice.js";
import { embeddedVaultOptions, openProject } from "./embedded-project.js";
import { errorMessage, openInBrowser } from "./open-browser.js";
import { inlineValue, separatedValue } from "./project-command.js";
import { loadWebAssets } from "./web-assets.js";
import { createWebUpdateNotice } from "./web-update-notice.js";

/** A fresh port on every run gives every run a fresh browser origin, so
 * nothing an earlier program left on that origin (a service worker, say) can
 * read the new token from the URL fragment. */
const DEFAULT_PORT = 0;

/** `--global` keeps its project in a state folder of the system, such as
 * `1667/State`. That folder name says nothing to a writer. */
const GLOBAL_PROJECT_NAME = "My stories";

export interface WebCommand {
  readonly data: string | null;
  readonly global: boolean;
  readonly port: number;
  readonly open: boolean;
  readonly demo: boolean;
}

export function parseWebCommand(argv: readonly string[]): WebCommand {
  let data = process.env.AI_1667_DATA ?? null;
  let explicitData = false;
  let global = false;
  let port = DEFAULT_PORT;
  let open = true;
  let demo = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === "--global") global = true;
    else if (argument === "--no-open") open = false;
    else if (argument === "--demo") demo = true;
    else if (argument === "--data") {
      data = separatedValue(argv, ++index, argument);
      explicitData = true;
    }
    else if (argument === "--port") port = webPort(separatedValue(argv, ++index, argument));
    else if (argument.startsWith("--data=")) {
      data = inlineValue(argument, "--data");
      explicitData = true;
    }
    else if (argument.startsWith("--port=")) port = webPort(inlineValue(argument, "--port"));
    else throw new Error(`unknown web option: ${argument}`);
  }
  // Like the TUI: only an explicit --data conflicts; AI_1667_DATA does not.
  if (global && explicitData) {
    throw new Error("--global and --data select different projects");
  }
  // Like the TUI's --demo: the demo opens no project, so a project option
  // with it is a mistake, not something to ignore.
  if (demo && explicitData) throw new Error("--data cannot be used with --demo");
  if (demo && global) throw new Error("--global cannot be used with --demo");
  return { data, global, port, open, demo };
}

function webPort(value: string): number {
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new Error("--port must be between 0 and 65535");
  }
  return port;
}

/**
 * `1667 web`: open the story project exactly like the embedded TUI does, hold
 * the Worker host so the project lock stays taken, and serve the app plus a
 * WebSocket bridge to that Worker on loopback, behind a per-run token.
 */
export async function runWebCommand(argv: readonly string[]): Promise<void> {
  const command = parseWebCommand(argv);
  if (command.demo) {
    await runWebDemo(command);
    return;
  }
  const opened = await openProject({ data: command.data, global: command.global });
  if (opened === null) return;

  // Same scope the embedded TUI's own backend uses for this project
  // (`readingPositionScope: { dataDir, origin: null }` in cli/src/main.ts),
  // so the TUI and `1667 web` share one store: whichever one last wrote a
  // story's position is what the other opens to.
  const readingPositionStoreFilePath = readingPositionStoreFile(opened.project.directory, null);
  configureReadingPositionStore(readingPositionStoreFilePath);
  const readingPositions: ReadingPositionsService = {
    // Not `loadReadingPositions`: that reads disk only, so a GET issued
    // within the ~400ms debounce window of this same host's own write would
    // see stale data even though the write already answered success.
    load: async () => readReadingPositionsWithPending({ file: readingPositionStoreFilePath }),
    set: (storyId, partId) => markReadingPositionDirty(storyId, partId, { file: readingPositionStoreFilePath })
  };

  // The hub does not exist until after the Worker host starts (it wraps the
  // http server the host has no reason to know about), but `createWorkerHost`
  // needs an `onRecoveryWarnings` callback now. This cell lets that callback
  // reach the hub once it does. It returns `void`, never `true`: the web UI
  // surfaces a recovery warning with its own Dismiss affordance instead of
  // the interactive TUI's hard fence, so a new mutation is never blocked on
  // it. The hub always re-reads the live snapshot itself, so the warnings
  // this callback receives go unused.
  let hub: WebBridgeHub | null = null;
  const host: WorkerHost = await createWorkerHost({
    dataDir: opened.project.directory,
    ...embeddedVaultOptions(opened.vault),
    onRecoveryWarnings: () => { hub?.broadcastRecoveryWarnings(); }
  });
  // Listen for Ctrl+C before anything is printed: once the URL is out, a
  // signal must always reach this handler and shut down cleanly, and a
  // signal during startup should still release the project lock.
  const stop = listenForStop(host);
  let localModel: LocalModelService | undefined;
  try {
    const recoveryWarnings: readonly WorkerRecoveryWarning[] = await host.recovery;
    if (recoveryWarnings.length > 0) {
      process.stderr.write(
        `1667 web: ${recoveryWarnings.length} recovery warning`
          + `${recoveryWarnings.length === 1 ? "" : "s"} from startup.\n`
      );
    }

    if (stop.settled()) return await finishStop(stop.outcome);

    // The same check the TUI runs, reaching the registry the same way under
    // the same cache key. It starts below, once the server can answer for
    // it; `/api/status` reads its result and the page shows a toast.
    const updateNotice = createWebUpdateNotice();
    localModel = await createLocalModelService(path.join(await resolveMachineTierRoot(), "local-model"));
    const assets = await loadWebAssets();
    const server = await startServer(command.port, {
      assets,
      projectLabel: opened.project.root,
      projectName: opened.project.source === "global"
        ? GLOBAL_PROJECT_NAME
        : path.basename(opened.project.root) || opened.project.root,
      factProposalProject: await localFactProposalProject(opened.project.directory),
      readingPositions,
      updateNotice,
      localModel
    });
    const stopUpdateCheck = updateNotice.start();
    try {
      hub = startWebBridgeServer({ webServer: server, host });
      process.stdout.write(
        `1667 web: serving ${terminalLineText(opened.project.root)} at ${server.url}\n`
      );
      process.stdout.write("Press Ctrl+C to stop.\n");
      if (command.open) await openPage(server.url);
      // A worker failure is not swallowed here: it propagates like any other
      // error, all the way to `runCli`, which already gives a
      // `BackendRestartRequiredError` its own exit path — the same one the
      // interactive TUI uses. Printing and swallowing it here would divert
      // it from that path.
      await finishStop(stop.outcome);
    } finally {
      // Before the server closes: the check holds a timer and can hold an
      // open registry request, and either would keep the process alive past
      // a Ctrl+C.
      stopUpdateCheck();
      // The http server's own connection draining may not reach an
      // already-upgraded WebSocket (host/web-bridge-server.ts's `close`
      // doc explains why), so the hub closes and destroys those first.
      await hub?.close();
      await server.close();
    }
  } finally {
    stop.dispose();
    // A focus change debounces its store write (~400ms); flush whatever is
    // still pending so a fast Ctrl+C never drops the reader's last position.
    flushReadingPositionPersist();
    await localModel?.close();
    // `host.dispose()` can itself throw `BackendRestartRequiredError` (it
    // keeps the project lock when the worker's exit is unproven). Letting
    // that propagate from a `finally` — rather than catching it — is what
    // gets it to `runCli`'s handler.
    await host.dispose();
  }
}

/**
 * `1667 web --demo`: serve the same app with no project and no worker. The
 * page finds `?demo` in its address and runs the TUI's demo fixture in the
 * tab (`web/src/app/demo-connection.ts`), so this server only serves assets:
 * no bridge, no lock, nothing written, and no update check.
 */
async function runWebDemo(command: WebCommand): Promise<void> {
  const server = await startServer(command.port, {
    assets: await loadWebAssets(),
    projectLabel: "demo",
    projectName: "demo",
    readingPositions: { load: async () => ({}), set: () => undefined },
    updateNotice: { read: () => NO_UPDATE_NOTICE }
  });
  try {
    // The per-run token in the fragment opens nothing here; leave it out.
    const url = `${new URL(server.url).origin}/?demo`;
    process.stdout.write(`1667 web: serving the demo at ${url}\n`);
    process.stdout.write("Press Ctrl+C to stop.\n");
    if (command.open) await openPage(url);
    await new Promise<void>((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
  } finally {
    await server.close();
  }
}

async function startServer(
  port: number,
  options: Omit<WebServerOptions, "port" | "version">
): Promise<WebServer> {
  try {
    return await startWebServer({ ...options, port, version: formatBuildVersion() });
  } catch (error) {
    throw new Error(
      `could not start 1667 web on 127.0.0.1:${port}: ${errorMessage(error)}. `
        + "Try a different --port."
    );
  }
}

async function openPage(url: string): Promise<void> {
  try {
    await openInBrowser(url);
  } catch (error) {
    process.stderr.write(
      `1667 web: could not open a browser automatically (${errorMessage(error)}). `
        + "Open the address above yourself.\n"
    );
  }
}

type StopOutcome =
  | { readonly kind: "signal" }
  | { readonly kind: "failure"; readonly error: Error };

interface StopListener {
  readonly outcome: Promise<StopOutcome>;
  settled(): boolean;
  dispose(): void;
}

/** Listen for a shutdown signal or the Worker dying on its own, whichever
 * comes first. `dispose` removes both signal listeners, so a run that stops
 * one way does not leave the other armed. */
function listenForStop(host: WorkerHost): StopListener {
  let settled = false;
  let resolveOutcome: (outcome: StopOutcome) => void = () => undefined;
  const outcome = new Promise<StopOutcome>((resolve) => {
    resolveOutcome = (value) => {
      settled = true;
      resolve(value);
    };
  });
  const onSignal = () => resolveOutcome({ kind: "signal" });
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  void host.failure.then((error) => resolveOutcome({ kind: "failure", error }));
  return {
    outcome,
    settled: () => settled,
    dispose: () => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
  };
}

async function finishStop(outcome: Promise<StopOutcome>): Promise<void> {
  const stopped = await outcome;
  if (stopped.kind === "failure") throw stopped.error;
}
