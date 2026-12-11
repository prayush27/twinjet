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
} else if (process.argv[2] === "hook" && (process.argv[3] === "claude" || process.argv[3] === "codex")) {
  try {
    let payload = "";
    if (process.argv[3] === "claude") for await (const c of process.stdin) payload += c;
    else payload = process.argv.length > 4 ? process.argv.at(-1)! : "";
    const { runHook } = await import("./hook.ts");
    await runHook(process.argv[3], payload, process.env);
  } catch {}
  process.exitCode = 0; // a hook must never fail Claude or Codex
} else if (process.argv[2] === "status") {
  const { status } = await import("./status.ts");
  process.stdout.write(status());
} else if (process.argv[2] === "handoff") {
  const { handoff } = await import("./status.ts");
  process.exitCode = await handoff(process.argv[3]);
} else if (process.argv[2] === "config") {
  const { configCmd } = await import("./status.ts");
  process.exitCode = configCmd(process.argv.slice(3));
} else if (process.argv[2] === "doctor") {
  const { doctor } = await import("./status.ts");
  process.exitCode = doctor();
} else if (process.argv.length === 3 && ["help", "--help", "-h"].includes(process.argv[2])) {
  const { HELP } = await import("./status.ts");
  process.stdout.write(HELP);
} else {
  // Anything that isn't a Twinjet command is a Claude launch.
  const { runTwinjet } = await import("./session.ts");
  process.exitCode = await runTwinjet(process.argv.slice(2));
}
