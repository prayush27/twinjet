import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { askYesNo } from "./ask.ts";
import { loadConfig } from "./config.ts";
import { detectTestCommand } from "./evidence.ts";
import { buildHandoff } from "./handoff.ts";
import { ensureDirs, paths } from "./paths.ts";
import { decideAfterClaude, findRunByLaunch } from "./tap.ts";
import { codexBudget } from "./usage.ts";
import { logError, pendingFile, real, resumeCommand, when } from "./util.ts";

const PASS_FLAGS = new Set(["-p", "--print", "-h", "--help", "-v", "--version"]);
const SUBCOMMANDS = new Set(["mcp", "config", "update", "doctor", "install", "setup-token", "agents", "plugin", "attach", "logs", "stop", "kill", "rm", "ultrareview"]);
const flag = (argv: string[], names: string[]) => argv.some((a) => names.some((n) => a === n || a.startsWith(n + "=")));

function userStatusLine(cwd: string): { command: string; padding?: number } | undefined {
  for (const f of [path.join(cwd, ".claude", "settings.local.json"), path.join(cwd, ".claude", "settings.json"), path.join(paths().claudeHome, "settings.json")]) {
    try {
      const s = JSON.parse(fs.readFileSync(f, "utf8")).statusLine;
      if (typeof s?.command === "string" && s.command) return s;
    } catch {}
  }
}

// Newest switch-back pack for this Claude session that knows Codex's session, so Codex can pick it up again.
function lastCodexSession(cwd: string, claudeSessionId: string): string | undefined {
  let best: { id: string; at: string } | undefined;
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(paths().handoffs); } catch {}
  for (const d of dirs) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(paths().handoffs, d, "meta.json"), "utf8"));
      if (m.direction === "back" && m.from === "codex" && m.cwd === cwd && m.toSessionId === claudeSessionId && typeof m.fromSessionId === "string" && m.fromSessionId && (!best || m.createdAt > best.at))
        best = { id: m.fromSessionId, at: m.createdAt };
    } catch {}
  }
  return best?.id;
}

const onPath = (bin: string, env: NodeJS.ProcessEnv) =>
  (env.PATH ?? "").split(path.delimiter).some((d) => { try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; } });

export async function runTwinjet(
  argv: string[],
  io: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream; env?: NodeJS.ProcessEnv; checkpointMs?: number } = {},
): Promise<number> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const env = io.env ?? process.env;
  const say = (s: string) => output.write(s + "\n");

  // While a child runs it owns Ctrl-C and hangups; otherwise exit so process "exit" handlers kill test runs.
  let child: ChildProcess | undefined;
  const onInt = () => { if (!child) process.exit(130); };
  const onHup = () => { if (!child) process.exit(129); };
  const onTerm = () => { child?.kill("SIGTERM"); process.exit(143); };
  process.on("SIGINT", onInt);
  process.on("SIGHUP", onHup);
  process.on("SIGTERM", onTerm);

  const run = (cmd: string, args: string[], childEnv: NodeJS.ProcessEnv): Promise<{ code: number; error?: Error; ms: number }> => {
    const start = Date.now();
    return new Promise((resolve) => {
      const c = spawn(cmd, args, { stdio: "inherit", env: childEnv });
      child = c;
      const done = (r: { code: number; error?: Error }) => { child = undefined; resolve({ ...r, ms: Date.now() - start }); };
      c.on("error", (error) => done({ code: 127, error }));
      c.on("exit", (code, sig) => done({ code: code ?? 128 + (sig ? os.constants.signals[sig] : 0) }));
    });
  };
  const failedFast = (r: { code: number; error?: Error; ms: number }) => !!r.error || (r.code !== 0 && r.ms < 3000);

  const build = async <T>(cwd: string, f: () => Promise<T>, after = " Nothing was switched."): Promise<T | undefined> => {
    const cmd = detectTestCommand(cwd);
    say(cmd ? `Building the handoff (running ${cmd}, up to 3 min)...` : "Building the handoff...");
    try { return await f(); } catch (e) {
      logError("handoff", e);
      say(`Twinjet could not build the handoff: ${e instanceof Error ? e.message : String(e)}.${after}`);
    }
  };

  try {
    if (argv.some((a) => PASS_FLAGS.has(a)) || SUBCOMMANDS.has(argv[0])) return (await run("claude", argv, env)).code;
    if (flag(argv, ["--settings"])) {
      say("Twinjet can't combine with --settings yet; running Claude without Twinjet.");
      return (await run("claude", argv, env)).code;
    }

    try { ensureDirs(); } catch (e) {
      logError("dirs", e);
      say(`Twinjet can't write to ${paths().home}; running Claude without handoffs.`);
      return (await run("claude", argv, env)).code;
    }
    const { threshold, neverHandoff } = loadConfig();
    const cwd = process.cwd();
    // Resuming a session through twinjet picks up its pending switch-back.
    const ri = argv.findIndex((a) => a === "-r" || a === "--resume");
    const resumeId = ri >= 0 ? argv[ri + 1] : argv.find((a) => a.startsWith("--resume="))?.slice(9);
    if (resumeId) fs.rmSync(pendingFile(resumeId), { force: true });
    if (neverHandoff.includes(real(cwd))) return (await run("claude", argv, env)).code;

    const launchId = randomUUID();
    const user = userStatusLine(cwd);
    const cli = fileURLToPath(new URL(`./cli${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url));
    const q = (p: string) => "'" + p.replace(/'/g, "'\\''") + "'";
    const settings = JSON.stringify({ statusLine: { type: "command", command: `${q(process.execPath)} ${q(cli)} tap`, padding: user?.padding ?? 0 } });
    const claudeEnv = { ...env, TWINJET_LAUNCH_ID: launchId, ...(user ? { TWINJET_USER_STATUSLINE: user.command } : {}) };
    const resuming = flag(argv, ["-r", "--resume", "-c", "--continue", "--session-id"]);
    let claudeArgs = [...(resuming ? [] : ["--session-id", randomUUID()]), "--settings", settings, ...argv];
    const checkpointDir = path.join(paths().handoffs, `${path.basename(cwd)}-${createHash("sha1").update(real(cwd)).digest("hex").slice(0, 8)}-checkpoint`);

    for (;;) {
      // Checkpoint while Claude runs near the limit, so a handoff exists even if usage jumps past 100%.
      let pending: Promise<void> | undefined;
      const checkpoint = setInterval(() => {
        const r = findRunByLaunch(launchId);
        if (pending || Math.max(r?.fiveHour?.pct ?? 0, r?.sevenDay?.pct ?? 0) < threshold - 5) return;
        pending = buildHandoff({ from: "claude", to: "codex", cwd, sessionPath: r!.transcriptPath || undefined, runTests: false, outDir: checkpointDir })
          .then(() => {}, (e) => logError("checkpoint", e))
          .finally(() => { pending = undefined; });
      }, io.checkpointMs ?? 180000);
      const claude = await run("claude", claudeArgs, claudeEnv);
      clearInterval(checkpoint);
      await pending;

      const state = findRunByLaunch(launchId);
      const d = decideAfterClaude(state, threshold, Date.now());
      if (d.kind === "exit" || !state) return claude.code;
      if (!onPath("codex", env)) {
        say("Codex isn't installed, so Twinjet can't hand off. Install it: npm i -g @openai/codex");
        return claude.code;
      }
      const budget = codexBudget();
      say(`Claude is at ${Math.round(d.pct)}% of its ${d.window} limit (resets ${when(d.resetsAt)}).`);
      say(`Codex budget left: ${budget ? `${Math.round(100 - budget.pct)}%` : "unknown"}`);
      say("Saying yes shares this repo with OpenAI (Codex).");
      if (!(await askYesNo("Continue in Codex? [y/n]", input, output))) return claude.code;

      const hasCheckpoint = fs.existsSync(path.join(checkpointDir, "prompt.txt"));
      let fwd = await build(cwd, () => buildHandoff({ from: "claude", to: "codex", cwd, sessionPath: state.transcriptPath || undefined, runTests: true }), hasCheckpoint ? "" : undefined);
      if (!fwd) {
        try {
          const at = JSON.parse(fs.readFileSync(path.join(checkpointDir, "meta.json"), "utf8")).createdAt;
          fwd = { dir: checkpointDir, prompt: fs.readFileSync(path.join(checkpointDir, "prompt.txt"), "utf8") };
          say(`Using a checkpoint from ${when(Date.parse(at) / 1000)}.`);
        } catch { return claude.code; }
      }
      const prev = lastCodexSession(cwd, state.sessionId);
      const resetMs = d.resetsAt * 1000;
      let notified = false;
      const notify = process.platform === "darwin" && !env.TWINJET_NO_NOTIFY
        ? setInterval(() => {
          const now = Date.now();
          if (notified || now < resetMs || now - resetMs > 600000) return;
          notified = true;
          spawn("osascript", ["-e", 'display notification "Claude is back. Quit Codex to switch back." with title "Twinjet"'], { detached: true, stdio: "ignore" })
            .on("error", () => {}).unref();
        }, 30000)
        : undefined;
      let codex = await run("codex", prev ? ["resume", prev, fwd.prompt] : [fwd.prompt], env);
      // an old Codex session can be gone: start a fresh one instead
      if (prev && failedFast(codex)) codex = await run("codex", [fwd.prompt], env);
      clearInterval(notify);
      if (failedFast(codex)) {
        say(`Codex could not start. Your handoff is at ${fwd.dir}`);
        return 1;
      }
      const forwardDir = fwd.dir;
      const back = () => build(cwd, () => buildHandoff({ from: "codex", to: "claude", cwd, previousDir: forwardDir, toSessionId: state.sessionId, runTests: true }));
      if (Date.now() < resetMs) {
        // Codex is done before Claude is back: write the switch-back now, run it later.
        const b = await back();
        if (!b) return codex.code;
        try {
          fs.writeFileSync(pendingFile(state.sessionId), JSON.stringify({ sessionId: state.sessionId, cwd, backDir: b.dir, resetsAt: d.resetsAt }, null, 2) + "\n");
        } catch (e) { logError("pending", e); }
        say(`Claude resets at ${when(d.resetsAt)}. To switch back then, run: ${resumeCommand(state.sessionId, b.dir)}`);
        return codex.code;
      }
      if (!(await askYesNo("Claude's limit has reset. Switch back to Claude? [y/n]", input, output))) return codex.code;
      const b = await back();
      if (!b) return codex.code;
      claudeArgs = ["--resume", state.sessionId, "--settings", settings, b.prompt];
    }
  } finally {
    process.removeListener("SIGINT", onInt);
    process.removeListener("SIGHUP", onHup);
    process.removeListener("SIGTERM", onTerm);
  }
}
