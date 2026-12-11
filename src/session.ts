import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { askYesNo } from "./ask.ts";
import { loadConfig } from "./config.ts";
import { buildBack, buildForward } from "./handoff.ts";
import { ensureDirs, paths } from "./paths.ts";
import { findRunByLaunch, type RunState } from "./tap.ts";
import { codexBudget } from "./usage.ts";

export type Decision = { kind: "exit" } | { kind: "offer-codex"; pct: number; resetsAt: number; window: "5-hour" | "weekly" };

export function decideAfterClaude(run: RunState | undefined, threshold: number, nowMs: number): Decision {
  let best: Decision = { kind: "exit" };
  for (const [window, w] of [["5-hour", run?.fiveHour], ["weekly", run?.sevenDay]] as const) {
    if (!w || w.pct < threshold || w.resetsAt * 1000 <= nowMs) continue;
    // both windows full: the later reset is the one that binds
    if (best.kind === "exit" || w.resetsAt > best.resetsAt) best = { kind: "offer-codex", pct: w.pct, resetsAt: w.resetsAt, window };
  }
  return best;
}

const PASS_FLAGS = new Set(["-p", "--print", "-h", "--help", "-v", "--version"]);
const SUBCOMMANDS = new Set(["mcp", "config", "update", "doctor", "install", "setup-token", "agents", "plugin", "attach", "logs", "stop", "kill", "rm", "ultrareview"]);
const flag = (argv: string[], names: string[]) => argv.some((a) => names.some((n) => a === n || a.startsWith(n + "=")));

const when = (resetsAt: number) => {
  const d = new Date(resetsAt * 1000);
  const t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? t : `${t}, ${d.toLocaleDateString("en-US", { weekday: "long" })}`;
};

function userStatusLine(cwd: string): { command: string; padding?: number } | undefined {
  for (const f of [path.join(cwd, ".claude", "settings.local.json"), path.join(cwd, ".claude", "settings.json"), path.join(paths().claudeHome, "settings.json")]) {
    try {
      const s = JSON.parse(fs.readFileSync(f, "utf8")).statusLine;
      if (typeof s?.command === "string" && s.command) return s;
    } catch {}
  }
}

// Newest switch-back pack for this folder that knows Codex's session, so Codex can pick it up again.
function lastCodexSession(cwd: string): string | undefined {
  let best: { id: string; at: string } | undefined;
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(paths().handoffs); } catch {}
  for (const d of dirs) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(paths().handoffs, d, "meta.json"), "utf8"));
      if (m.direction === "back" && m.cwd === cwd && typeof m.codexSessionId === "string" && m.codexSessionId && (!best || m.createdAt > best.at))
        best = { id: m.codexSessionId, at: m.createdAt };
    } catch {}
  }
  return best?.id;
}

function logError(where: string, e: unknown): void {
  try {
    fs.appendFileSync(paths().errors, `${new Date().toISOString()} ${where} ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}\n`);
  } catch {}
}

export async function runTwinjet(
  argv: string[],
  io: { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream; env?: NodeJS.ProcessEnv; checkpointMs?: number } = {},
): Promise<number> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const env = io.env ?? process.env;
  const say = (s: string) => output.write(s + "\n");

  // While a child runs it owns Ctrl-C; otherwise exit so process "exit" handlers kill test runs.
  let child: ChildProcess | undefined;
  const onInt = () => { if (!child) process.exit(130); };
  const onTerm = () => { child?.kill("SIGTERM"); process.exit(143); };
  process.on("SIGINT", onInt);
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

  const build = async <T>(f: () => Promise<T>): Promise<T | undefined> => {
    try { return await f(); } catch (e) {
      logError("handoff", e);
      say(`Twinjet could not build the handoff: ${e instanceof Error ? e.message : String(e)}. Nothing was switched.`);
    }
  };

  try {
    if (argv.some((a) => PASS_FLAGS.has(a)) || SUBCOMMANDS.has(argv[0])) return (await run("claude", argv, env)).code;
    if (flag(argv, ["--settings"])) {
      say("Twinjet can't combine with --settings yet; running Claude without Twinjet.");
      return (await run("claude", argv, env)).code;
    }

    const { threshold } = loadConfig();
    ensureDirs();
    const cwd = process.cwd();
    const launchId = randomUUID();
    const user = userStatusLine(cwd);
    const cli = fileURLToPath(new URL(`./cli${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url));
    const q = (p: string) => "'" + p.replace(/'/g, "'\\''") + "'";
    const settings = JSON.stringify({ statusLine: { type: "command", command: `${q(process.execPath)} ${q(cli)} tap`, padding: user?.padding ?? 0 } });
    const claudeEnv = { ...env, TWINJET_LAUNCH_ID: launchId, ...(user ? { TWINJET_USER_STATUSLINE: user.command } : {}) };
    const resuming = flag(argv, ["-r", "--resume", "-c", "--continue", "--session-id"]);
    let claudeArgs = [...(resuming ? [] : ["--session-id", randomUUID()]), "--settings", settings, ...argv];

    for (;;) {
      // Checkpoint while Claude runs near the limit, so a handoff exists even if usage jumps past 100%.
      let pending: Promise<void> | undefined;
      const checkpoint = setInterval(() => {
        const r = findRunByLaunch(launchId);
        if (pending || Math.max(r?.fiveHour?.pct ?? 0, r?.sevenDay?.pct ?? 0) < threshold - 5) return;
        pending = buildForward({ cwd, transcriptPath: r!.transcriptPath || undefined, runTests: false, outDir: path.join(paths().handoffs, `${path.basename(cwd)}-checkpoint`) })
          .then(() => {}, (e) => logError("checkpoint", e))
          .finally(() => { pending = undefined; });
      }, io.checkpointMs ?? 180000);
      const claude = await run("claude", claudeArgs, claudeEnv);
      clearInterval(checkpoint);
      await pending;

      const state = findRunByLaunch(launchId);
      const d = decideAfterClaude(state, threshold, Date.now());
      if (d.kind === "exit" || !state) return claude.code;
      const budget = codexBudget();
      say(`Claude is at ${Math.round(d.pct)}% of its ${d.window} limit (resets ${when(d.resetsAt)}).`);
      say(`Codex budget left: ${budget ? `${Math.round(100 - budget.pct)}%` : "unknown"}`);
      say("Saying yes shares this repo with OpenAI (Codex).");
      if (!(await askYesNo("Continue in Codex? [y/n]", input, output))) return claude.code;

      const fwd = await build(() => buildForward({ cwd, transcriptPath: state.transcriptPath || undefined, runTests: true }));
      if (!fwd) return claude.code;
      const prev = lastCodexSession(cwd);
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
      const codex = await run("codex", prev ? ["resume", prev, fwd.prompt] : [fwd.prompt], env);
      clearInterval(notify);
      if (codex.error || (codex.code !== 0 && codex.ms < 3000)) {
        say(`Codex could not start. Your handoff is at ${fwd.dir}`);
        return 1;
      }
      if (Date.now() < resetMs) {
        say(`Claude resets at ${when(d.resetsAt)}. Run "twinjet" again after that to switch back.`);
        return codex.code;
      }
      if (!(await askYesNo("Claude's limit has reset. Switch back to Claude? [y/n]", input, output))) return codex.code;
      const back = await build(() => buildBack({ cwd, forwardDir: fwd.dir, claudeSessionId: state.sessionId, runTests: true }));
      if (!back) return codex.code;
      claudeArgs = ["--resume", state.sessionId, "--settings", settings, back.prompt];
    }
  } finally {
    process.removeListener("SIGINT", onInt);
    process.removeListener("SIGTERM", onTerm);
  }
}
