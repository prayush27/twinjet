#!/usr/bin/env node
if (process.argv[2] === "tap") {
  const { runTap } = await import("./tap.ts");
  let stdin = "";
  for await (const c of process.stdin) stdin += c;
  process.stdout.write(await runTap(stdin, process.env));
} else {
  console.log("Usage: twinjet [--help]\n\nHands a Claude Code session to Codex when Claude nears its usage limit.");
}
