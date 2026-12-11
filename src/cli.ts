#!/usr/bin/env node
if (process.argv[2] === "tap") {
  let stdin = "";
  try {
    for await (const c of process.stdin) stdin += c;
    const { runTap } = await import("./tap.ts");
    process.stdout.write(await runTap(stdin, process.env));
  } catch {
    // Twinjet itself is broken: still show the user's own status line, best effort.
    try {
      const cmd = process.env.TWINJET_USER_STATUSLINE;
      if (cmd) {
        const { spawnSync } = await import("node:child_process");
        process.stdout.write(spawnSync("sh", ["-c", cmd], { input: stdin, timeout: 5000, encoding: "utf8" }).stdout ?? "");
      }
    } catch {}
  }
  process.exitCode = 0; // the tap must never fail Claude's status line
} else {
  console.log("Usage: twinjet [--help]\n\nHands a Claude Code session to Codex when Claude nears its usage limit.");
}
