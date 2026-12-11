import fs from "node:fs";
import path from "node:path";
import type { Engine } from "./engines.ts";
import { ensureDirs, paths } from "./paths.ts";
import type { Window } from "./tap.ts";
import { safeName } from "./util.ts";

export type Ask = { kind: "switch"; window: "5-hour" | "weekly"; pct: number; resetsAt: number } | { kind: "back" };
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
  home?: { engine: Engine; sessionId: string; resetsAt: number; previousDir: string };
  updatedAt: number;
};

const launchFile = (id: string) => path.join(paths().runs, `launch-${safeName(id)}.json`);

export function readLaunch(id: string): LaunchState | undefined {
  try { return JSON.parse(fs.readFileSync(launchFile(id), "utf8")); } catch {}
}

// Hooks for one launch run one after another, so last writer wins; tmp+rename keeps readers off partial files.
export function updateLaunch(id: string, f: (s: LaunchState) => LaunchState, env: NodeJS.ProcessEnv = process.env): LaunchState {
  ensureDirs();
  const prev = readLaunch(id) ?? { launchId: id, engine: env.TWINJET_ENGINE === "codex" ? "codex" : "claude", cwd: env.TWINJET_CWD || "", turns: 0, asked: [], updatedAt: 0 };
  const next = { ...f(prev), updatedAt: Date.now() };
  const file = launchFile(id);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return next;
}

export function dueQuestion(s: LaunchState, threshold: number, nowMs: number): Ask | undefined {
  if (s.home && nowMs >= s.home.resetsAt * 1000 && !s.asked.includes(`back:${s.home.resetsAt}`)) return { kind: "back" };
  let best: Ask | undefined;
  for (const [window, w] of [["5-hour", s.fiveHour], ["weekly", s.sevenDay]] as const) {
    if (!w || w.pct < threshold || w.resetsAt * 1000 <= nowMs || s.asked.includes(`${s.engine}:${window}:${w.resetsAt}`)) continue;
    // both windows full: the later reset is the one that binds
    if (!best || (best.kind === "switch" && w.resetsAt > best.resetsAt)) best = { kind: "switch", window, pct: w.pct, resetsAt: w.resetsAt };
  }
  return best;
}
