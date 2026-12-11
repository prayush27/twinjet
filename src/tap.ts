import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig } from "./config.ts";
import { ensureDirs, paths } from "./paths.ts";

export type Window = { pct: number; resetsAt: number };
export type RunState = { sessionId: string; cwd: string; transcriptPath: string; fiveHour?: Window; sevenDay?: Window; updatedAt: number; launchId?: string };

const runFile = (id: string) => path.join(paths().runs, `${id.replace(/[^\w.-]/g, "_")}.json`);

export function readRun(sessionId: string): RunState | undefined {
  try { return JSON.parse(fs.readFileSync(runFile(sessionId), "utf8")); } catch {}
}

// The twinjet launch that started this Claude; a resumed session keeps its first one.
export function findRunByLaunch(launchId: string): RunState | undefined {
  let best: RunState | undefined;
  let names: string[] = [];
  try { names = fs.readdirSync(paths().runs).filter((n) => n.endsWith(".json")); } catch {}
  for (const n of names) {
    try {
      const r: RunState = JSON.parse(fs.readFileSync(path.join(paths().runs, n), "utf8"));
      if (r.launchId === launchId && (!best || r.updatedAt > best.updatedAt)) best = r;
    } catch {}
  }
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
    launchId: prev?.launchId || env.TWINJET_LAUNCH_ID || undefined,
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
    const f = run.fiveHour;
    if (f && f.pct >= loadConfig().threshold) {
      const t = new Date(f.resetsAt * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      banner = `Twinjet: Claude at ${Math.round(f.pct)}% (resets ${t}). Exit Claude to continue in Codex.`;
    }
  } catch (e) {
    logError(e);
  }
  try {
    const cmd = env.TWINJET_USER_STATUSLINE;
    if (cmd) {
      const r = spawnSync("sh", ["-c", cmd], { input: stdin, env, timeout: 5000, encoding: "utf8" });
      if (!r.error) user = r.stdout ?? "";
    }
  } catch (e) {
    logError(e);
  }
  if (!banner) return user;
  return user ? `${user.replace(/\n$/, "")}\n${banner}` : banner;
}

function logError(e: unknown): void {
  try {
    const msg = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");
    fs.mkdirSync(paths().home, { recursive: true });
    fs.appendFileSync(paths().errors, `${new Date().toISOString()} tap ${msg}\n`);
  } catch {}
}
