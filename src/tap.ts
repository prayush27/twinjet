import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig } from "./config.ts";
import { ensureDirs, paths } from "./paths.ts";
import { writeClaudeUsage } from "./state.ts";
import { logError, readRuns, safeName } from "./util.ts";

export type Window = { pct: number; resetsAt: number };
export type RunState = { sessionId: string; cwd: string; transcriptPath: string; fiveHour?: Window; sevenDay?: Window; updatedAt: number; launchId?: string };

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

const runFile = (id: string) => path.join(paths().runs, `${safeName(id)}.json`);

export function readRun(sessionId: string): RunState | undefined {
  try { return JSON.parse(fs.readFileSync(runFile(sessionId), "utf8")); } catch {}
}

// The twinjet launch now running this Claude session; a resume (-r/-c) takes it over.
export function findRunByLaunch(launchId: string): RunState | undefined {
  let best: RunState | undefined;
  for (const r of readRuns()) if (r.launchId === launchId && (!best || r.updatedAt > best.updatedAt)) best = r;
  return best;
}

const win = (w: any): Window | undefined =>
  typeof w?.used_percentage === "number" && Number.isFinite(w.resets_at) ? { pct: w.used_percentage, resetsAt: w.resets_at } : undefined;

function record(stdin: string, env: NodeJS.ProcessEnv): RunState {
  let d: any;
  try { d = JSON.parse(stdin); } catch { throw new Error("invalid JSON on stdin"); } // never echo input into the log
  if (typeof d.session_id !== "string" || !d.session_id) throw new Error("no session_id");
  ensureDirs();
  const prev = readRun(d.session_id);
  const run: RunState = {
    sessionId: d.session_id,
    cwd: prev?.cwd || d.cwd || d.workspace?.current_dir || "", // first cwd wins: Claude's shell cds later
    transcriptPath: d.transcript_path || prev?.transcriptPath || "",
    fiveHour: win(d.rate_limits?.five_hour) ?? prev?.fiveHour,
    sevenDay: win(d.rate_limits?.seven_day) ?? prev?.sevenDay,
    updatedAt: Date.now(),
    launchId: env.TWINJET_LAUNCH_ID || prev?.launchId || undefined,
  };
  const file = runFile(d.session_id);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(run, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return run;
}

export async function runTap(stdin: string, env: NodeJS.ProcessEnv): Promise<string> {
  let banner = "";
  let user = "";
  try {
    const run = record(stdin, env);
    try {
      if (env.TWINJET_LAUNCH_ID) writeClaudeUsage(env.TWINJET_LAUNCH_ID, { fiveHour: run.fiveHour, sevenDay: run.sevenDay });
    } catch (e) {
      logError("tap", e); // the banner still shows
    }
    const d = decideAfterClaude(run, loadConfig().threshold, Date.now());
    if (d.kind === "offer-codex")
      banner = `Twinjet: Claude at ${Math.round(d.pct)}% of its ${d.window} limit. Twinjet will ask after this reply.`;
  } catch (e) {
    logError("tap", e);
  }
  try {
    const cmd = env.TWINJET_USER_STATUSLINE;
    if (cmd) {
      // shortcut: under heavy load spawn can fail; status line then shows only Twinjet's banner for one refresh
      const r = spawnSync("sh", ["-c", cmd], { input: stdin, env, timeout: 5000, encoding: "utf8" });
      user = r.stdout ?? ""; // keep the output even on an error: a command that ignores its input gives EPIPE on Linux
    }
  } catch (e) {
    logError("tap", e);
  }
  if (!banner) return user;
  return user ? `${user.replace(/\n$/, "")}\n${banner}` : banner;
}
