import fs from "node:fs";
import path from "node:path";
import type { Engine } from "./engines.ts";
import { ensureDirs, paths } from "./paths.ts";
import type { Window } from "./tap.ts";
import { safeName } from "./util.ts";

export type Ask = { kind: "switch"; window: "5-hour" | "weekly"; pct: number; resetsAt: number } | { kind: "back" } | { kind: "manual" };
export const askKey = (e: Engine, a: { window: string; resetsAt: number; pct: number }) => `${e}:${a.window}:${a.resetsAt}${a.pct >= 100 ? ":full" : ""}`;
// The same window can report a reset time a few seconds apart, so times within half an hour count as one.
function wasAsked(asked: string[], key: string): boolean {
  const cut = (k: string) => { const [e, w, at, full] = k.split(":"); return { id: `${e}:${w}:${full ?? ""}`, at: Number(at) }; };
  const k = cut(key);
  return asked.some((a) => { const b = cut(a); return b.id === k.id && Math.abs(b.at - k.at) < 1800; });
}
export type LaunchState = {
  launchId: string;
  engine: Engine;
  sessionId?: string;
  cwd: string;
  transcriptPath?: string;
  fiveHour?: Window;
  sevenDay?: Window;
  lastMessage?: string;
  turns: number;
  asked: string[];
  ask?: Ask;
  home?: { resetsAt: number }; // when the engine the user came from is usable again
  busy?: boolean; // a prompt was sent and its reply has not ended
  background?: number; // tasks still running: stopping the CLI would kill them
  updatedAt: number;
};

const launchFile = (id: string) => path.join(paths().runs, `launch-${safeName(id)}.json`);
const usageFile = (id: string) => path.join(paths().runs, `launch-${safeName(id)}.usage.json`);
type Usage = { fiveHour?: Window; sevenDay?: Window; updatedAt: number };

const readJson = (f: string): any => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch {} };
function writeAtomic(file: string, data: unknown): void {
  ensureDirs();
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file); // readers never see a partial file
}

// Claude usage comes only from the status line tap, which writes its own file so it never races the hook.
export function writeClaudeUsage(id: string, u: { fiveHour?: Window; sevenDay?: Window }): void {
  const prev: Usage | undefined = readJson(usageFile(id));
  writeAtomic(usageFile(id), { fiveHour: u.fiveHour ?? prev?.fiveHour, sevenDay: u.sevenDay ?? prev?.sevenDay, updatedAt: Date.now() });
}

// The tap's Claude usage overrides the stored windows, but only while the launch is on Claude.
export function withClaudeUsage(s: LaunchState): LaunchState {
  if (s.engine !== "claude") return s;
  const u: Usage | undefined = readJson(usageFile(s.launchId));
  return u ? { ...s, fiveHour: u.fiveHour ?? s.fiveHour, sevenDay: u.sevenDay ?? s.sevenDay } : s;
}

export function readLaunch(id: string): LaunchState | undefined {
  const s: LaunchState | undefined = readJson(launchFile(id));
  return s && withClaudeUsage(s);
}

// Only the hook writes launch-<id>.json, and hooks for one launch run one after another, so last writer wins.
export function updateLaunch(id: string, f: (s: LaunchState) => LaunchState, env: NodeJS.ProcessEnv = process.env): LaunchState {
  const prev = readLaunch(id) ?? withClaudeUsage({ launchId: id, engine: env.TWINJET_ENGINE === "codex" ? "codex" : "claude", cwd: env.TWINJET_CWD || "", turns: 0, asked: [], updatedAt: 0 });
  const next = { ...f(prev), updatedAt: Date.now() };
  writeAtomic(launchFile(id), next);
  return next;
}

export function dueQuestion(s: LaunchState, threshold: number, nowMs: number): Ask | undefined {
  if (s.home && nowMs >= s.home.resetsAt * 1000 && !s.asked.includes(`back:${s.home.resetsAt}`)) return { kind: "back" };
  let best: Ask | undefined;
  for (const [window, w] of [["5-hour", s.fiveHour], ["weekly", s.sevenDay]] as const) {
    if (!w || w.pct < threshold || w.resetsAt * 1000 <= nowMs || wasAsked(s.asked, askKey(s.engine, { window, ...w }))) continue;
    // both windows full: the later reset is the one that binds
    if (!best || (best.kind === "switch" && w.resetsAt > best.resetsAt)) best = { kind: "switch", window, pct: w.pct, resetsAt: w.resetsAt };
  }
  return best;
}
