import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  INSTALL_VERSION,
  execFileAsync,
  hostShellInstallerTarget,
  writeFakeArchive
} from "./release-install-script-fixture.js";
import { createInstallerArchiveHarness } from "./release-install-script-harness.js";

/**
 * The Shell Installer puts 1667 in ~/.local/bin, which is not on PATH on a stock
 * Mac. Each case installs into its own HOME with the default Install Root, then
 * starts new shells the way a terminal does and types the command.
 */

/** PATH as a stock macOS terminal has it: without ~/.local/bin. */
const STOCK_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

interface InstallerHome {
  readonly home: string;
  install(env?: NodeJS.ProcessEnv, args?: readonly string[]): Promise<string>;
  /** What a new shell prints for `command`. */
  shell(argv: readonly string[], command: string, env?: NodeJS.ProcessEnv): Promise<string>;
}

async function installerHome(t: TestContext, shellPath: string): Promise<InstallerHome | null> {
  const target = hostShellInstallerTarget();
  if (target === null) {
    t.skip("Host cannot run the POSIX Shell Installer");
    return null;
  }
  const harness = await createInstallerArchiveHarness(t, target, "install-path");
  const scriptPath = await harness.prepare(
    "path",
    async (archivePath) => await writeFakeArchive(archivePath, INSTALL_VERSION, target)
  );
  // A space, because a real HOME can have one and the profile line must quote it.
  const home = path.join(harness.root, "home folder");
  await mkdir(home, { mode: 0o755 });
  const base = { HOME: home, SHELL: shellPath, PATH: STOCK_PATH, TERM: "dumb" };
  return {
    home,
    install: async (env = {}, args = []) =>
      (await execFileAsync("sh", [scriptPath, ...args], { cwd: home, env: { ...base, ...env } })).stdout,
    shell: async ([file, ...args], command, env = {}) =>
      (await execFileAsync(file!, [...args, command], { cwd: home, env: { ...base, ...env } })).stdout.trim()
  };
}

test("Shell Installer makes 1667 work in each new zsh terminal, once", async (t) => {
  const zsh = "/bin/zsh";
  const host = await installerHome(t, zsh);
  if (host === null) return;
  const profile = path.join(host.home, ".zshrc");

  assert.match(await host.install({}, ["--dry-run"]), /dry-run: would add .*\/\.local\/bin to PATH in .*\/\.zshrc/u);
  assert.equal(existsSync(profile), false);

  const first = await host.install();
  assert.match(first, /Added .*\/\.local\/bin to PATH in .*\/\.zshrc\nOpen a new terminal/u);
  if (existsSync(zsh)) {
    assert.equal(await host.shell([zsh, "-i", "-c"], "1667"), "stub");
    assert.equal(await host.shell([zsh, "-l", "-i", "-c"], "1667"), "stub");
  } else {
    t.diagnostic("no zsh on this host; the new terminal was not started");
  }

  // The same terminal still has the old PATH, so this run must see the line.
  const saved = await readFile(profile, "utf8");
  const second = await host.install();
  assert.match(second, /already installed/u);
  assert.match(second, /Open a new terminal/u);
  assert.equal(await readFile(profile, "utf8"), saved);
});

test("Shell Installer uses the zsh profile directory that the terminal uses", async (t) => {
  const host = await installerHome(t, "/bin/zsh");
  if (host === null) return;
  const directory = path.join(host.home, "zsh");
  await mkdir(directory);
  await host.install({ ZDOTDIR: directory });
  assert.match(await readFile(path.join(directory, ".zshrc"), "utf8"), /\.local\/bin/u);
  assert.equal(existsSync(path.join(host.home, ".zshrc")), false);
});

test("Shell Installer makes 1667 work in new bash terminals and keeps the profile that bash reads", async (t) => {
  const host = await installerHome(t, "/bin/bash");
  if (host === null) return;
  // No final newline: the added line must not join the last line of the file.
  await writeFile(path.join(host.home, ".profile"), "export FROM_PROFILE=kept");
  await writeFile(path.join(host.home, ".bashrc"), "export FROM_BASHRC=kept");

  await host.install();
  // macOS opens a login shell in each terminal. Linux opens an interactive one.
  // The system profile can print first: Ubuntu shows a hint about sudo.
  assert.match(await host.shell(["/bin/bash", "-l", "-c"], 'echo "$FROM_PROFILE"; 1667'), /(?:^|\n)kept\nstub$/u);
  assert.match(await host.shell(["/bin/bash", "-i", "-c"], 'echo "$FROM_BASHRC"; 1667'), /(?:^|\n)kept\nstub$/u);
});

test("Shell Installer leaves shell profiles alone when it must", async (t) => {
  const host = await installerHome(t, "/bin/zsh");
  if (host === null) return;
  const profile = path.join(host.home, ".zshrc");
  const manual = /Add this directory to PATH:\n {2}export PATH="\$HOME\/\.local\/bin:\$PATH"/u;

  // The opt-out has the name that the PowerShell Installer uses.
  assert.match(await host.install({ AI_1667_SKIP_PATH_UPDATE: "1" }), manual);
  assert.equal(existsSync(profile), false);

  // A shell that this Installer does not know.
  assert.match(await host.install({ SHELL: "/usr/bin/fish" }), manual);
  assert.equal(existsSync(profile), false);

  // The person already set PATH in some other way.
  const ready = await host.install({ PATH: `${host.home}/.local/bin:${STOCK_PATH}` });
  assert.doesNotMatch(ready, /PATH/u);
  assert.equal(existsSync(profile), false);

  // A profile that another tool manages is often read-only. The installation
  // must still succeed and tell the person what to do.
  await writeFile(profile, "# managed\n");
  await chmod(profile, 0o444);
  if (process.getuid?.() === 0) {
    t.diagnostic("root ignores file modes; read-only profile not exercised");
    return;
  }
  assert.match(await host.install(), manual);
  assert.equal(await readFile(profile, "utf8"), "# managed\n");
});

test("Shell Installer keeps a directory that other accounts can change out of the profile", async (t) => {
  const host = await installerHome(t, "/bin/zsh");
  if (host === null) return;
  const profile = path.join(host.home, ".zshrc");
  await writeFile(profile, "# mine\n");
  const shared = path.join(host.home, "shared");
  await mkdir(shared);
  await chmod(shared, 0o777);
  const args = ["--prefix", shared, "--force"];

  const waived = await host.install({}, args);
  assert.match(waived, /Installed 1667/u);
  assert.match(waived, /did not change your shell profile, because another account could put programs in .*\/shared\.\n/u);
  assert.match(waived, /Add this directory to PATH:\n {2}export PATH="\$HOME\/shared:\$PATH"/u);
  assert.equal(await readFile(profile, "utf8"), "# mine\n");

  // --force on a safe directory waives nothing, so the profile changes as usual.
  await chmod(shared, 0o755);
  assert.match(await host.install({}, args), /Added .*\/shared to PATH in .*\/\.zshrc\nOpen a new terminal/u);
  assert.match(await readFile(profile, "utf8"), /\$HOME\/shared:/u);
});
