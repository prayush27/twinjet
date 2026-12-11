#!/usr/bin/env node
if (process.argv[2] === "tap") {
  const { runTap } = await import("./tap.ts");
  try {
    let stdin = "";
    for await (const c of process.stdin) stdin += c;
    process.stdout.write(await runTap(stdin, process.env));
  } catch {}
  process.exitCode = 0; // the tap must never fail Claude's status line
} else {
  console.log("Usage: twinjet [--help]\n\nHands a Claude Code session to Codex when Claude nears its usage limit.");
}
