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
    process.stdout.write(await runHook(process.argv[3], payload, process.env));
  } catch {}
  process.exitCode = 0; // a hook must never fail Claude or Codex
} else if (process.argv[2] === "seen") {
  try { (await import("./catchup.ts")).recordSeen(process.argv[3] ?? ""); } catch (e) { (await import("./util.ts")).logError("seen", e); }
} else if (process.argv[2] === "install" || process.argv[2] === "uninstall") {
  const { installCmd } = await import("./commands.ts");
  process.exitCode = await installCmd(process.argv[2]);
} else if (process.argv[2] === "switch") {
  const { switchCmd } = await import("./commands.ts");
  process.exitCode = await switchCmd(process.argv[3]);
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
} else if (process.argv[2] === "claude" || process.argv[2] === "codex") {
  const { launch } = await import("./commands.ts");
  process.exitCode = await launch(process.argv[2], process.argv.slice(3));
} else if (process.argv[2] === "--version" || process.argv[2] === "-v") {
  const { readFileSync } = await import("node:fs");
  console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
} else {
  const { HELP } = await import("./status.ts");
  const known = !process.argv[2] || ["help", "--help", "-h"].includes(process.argv[2]);
  (known ? process.stdout : process.stderr).write((known ? "" : `Unknown command: ${process.argv[2]}\n\n`) + HELP);
  process.exitCode = known ? 0 : 1;
}
