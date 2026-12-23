import { spawnSync, type ChildProcess } from "node:child_process";
import type { Engine } from "./engines.ts";

// Leave the alternate screen, show the cursor, and turn off bracketed paste, focus reports, mouse reports,
// the kitty keyboard protocol and colors, then clear what is left below the cursor: Codex does none of this when it is stopped from outside.
const RESTORE = "\x1b[?1049l\x1b[?25h\x1b[?2004l\x1b[?1004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[<u\x1b[0m";

export function restoreTerminal(output: NodeJS.WritableStream, engine: Engine): void {
  if (!(output as NodeJS.WriteStream).isTTY) return;
  // Claude says goodbye ("Resume this session with: ...") on top of its own input box. Start from the input line, three rows up, so the question isn't mixed with it.
  output.write(RESTORE + (engine === "claude" ? "\x1b[3A\r\x1b[J" : "\r\n\x1b[J"));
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
