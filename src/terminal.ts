import { spawnSync, type ChildProcess } from "node:child_process";

// Leave the alternate screen, show the cursor, and turn off bracketed paste, focus reports, mouse reports,
// the kitty keyboard protocol and colors, then clear what is left below the cursor: Codex does none of this when it is stopped from outside.
const RESTORE = "\x1b[?1049l\x1b[?25h\x1b[?2004l\x1b[?1004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[<u\x1b[0m\r\n\x1b[J";

export function restoreTerminal(output: NodeJS.WritableStream): void {
  if (!(output as NodeJS.WriteStream).isTTY) return;
  output.write(RESTORE);
  spawnSync("stty", ["sane"], { stdio: ["inherit", "ignore", "ignore"] });
}

export function stopChild(child: ChildProcess, graceMs = 5000): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const hard = setTimeout(() => child.kill("SIGKILL"), graceMs);
    child.once("exit", () => { clearTimeout(hard); resolve(); });
    child.kill("SIGTERM");
  });
}
