/** A running Windows program that keeps its environment current, as Explorer does. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

/** The wait for a line covers a cold start of PowerShell and its C# compiler. */
const LINE_TIMEOUT_MS = 30_000;

// The read of Handle creates a hidden top-level window. A broadcast does not
// reach a message-only window.
const PROGRAM = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
public sealed class EnvironmentWindow : Form {
  public static void Run() {
    EnvironmentWindow window = new EnvironmentWindow();
    if (window.Handle == IntPtr.Zero) throw new InvalidOperationException();
    Console.WriteLine("ready");
    Application.Run();
    GC.KeepAlive(window);
  }
  protected override void WndProc(ref Message message) {
    if (message.Msg == 0x001A &&
        Marshal.PtrToStringUni(message.LParam) == "Environment") {
      using (RegistryKey key = Registry.CurrentUser.OpenSubKey("Environment")) {
        Console.WriteLine(key.GetValue(
          "Path", "", RegistryValueOptions.DoNotExpandEnvironmentNames));
      }
      Thread.Sleep(Timeout.Infinite);
    }
    base.WndProc(ref message);
  }
}
"@
[EnvironmentWindow]::Run()
`;

/**
 * Starts the program. It reads the user `Path` when Windows tells it that the
 * environment changed. After that, it answers no message.
 */
export async function startProgramWithEnvironment(scratch: string): Promise<{
  /** The unexpanded user `Path` that the program read after the change. */
  readonly pathAfterChange: () => Promise<string>;
  readonly stop: () => Promise<void>;
}> {
  const script = path.join(scratch, "environment-window.ps1");
  await writeFile(script, PROGRAM);
  const child = spawn("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script
  ], { stdio: ["ignore", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const nextLine = async (expected: string): Promise<string> => {
    let timer: NodeJS.Timeout | undefined;
    try {
      const line = await Promise.race([
        lines.next(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`The program did not report ${expected}.`)),
            LINE_TIMEOUT_MS
          );
        })
      ]);
      if (line.done === true) throw new Error(`The program ended before ${expected}.`);
      return line.value;
    } finally {
      clearTimeout(timer);
    }
  };
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  };
  try {
    const start = await nextLine("its start");
    if (start !== "ready") throw new Error(`The program wrote: ${JSON.stringify(start)}`);
  } catch (error) {
    await stop();
    throw error;
  }
  return { pathAfterChange: () => nextLine("an environment change"), stop };
}
