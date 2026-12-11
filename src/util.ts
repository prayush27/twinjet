import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths.ts";
import type { RunState } from "./tap.ts";
import { ENGINES, label, type Engine } from "./engines.ts";

// Openings of Twinjet's own prompts; every prompt Twinjet writes starts with one of these.
export const TAKEOVER = (from: Engine, _to: Engine) => `You are taking over a coding task from ${label(from)}, which hit its usage limit.`;
export const BACK = (from: Engine) => `Your usage limit has reset. While you were out, ${label(from)} continued this task.`;
// So parsers can tell Twinjet's prompts from messages the user typed.
export function isTwinjetPrompt(text: string): boolean {
  const t = text.trim();
  return ENGINES.some((a) => t.startsWith(BACK(a)) || ENGINES.some((b) => t.startsWith(TAKEOVER(a, b))));
}

// "3:05 PM", or "3:05 PM, Friday" when it is not today.
export function when(resetsAt: number): string {
  const d = new Date(resetsAt * 1000);
  const t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? t : `${t}, ${d.toLocaleDateString("en-US", { weekday: "long" })}`;
}

export function logError(where: string, e: unknown): void {
  try {
    fs.mkdirSync(paths().home, { recursive: true, mode: 0o700 });
    fs.appendFileSync(paths().errors, `${new Date().toISOString()} ${where} ${(e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ")}\n`);
  } catch {}
}

export function readRuns(): RunState[] {
  const out: RunState[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(paths().runs).filter((n) => n.endsWith(".json") && !n.startsWith("launch-")); } catch {} // launch-* is per-launch state, not a run
  for (const n of names) {
    try { out.push(JSON.parse(fs.readFileSync(path.join(paths().runs, n), "utf8"))); } catch {}
  }
  return out;
}

// realpath of the nearest existing ancestor, so /tmp and /private/tmp compare equal even for files not on disk.
export function real(p: string): string {
  const tail: string[] = [];
  for (let cur = p; ; cur = path.dirname(cur)) {
    try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch {}
    if (path.dirname(cur) === cur) return p;
    tail.push(path.basename(cur));
  }
}

export const safeName = (id: string) => id.replace(/[^\w.-]/g, "_");
export const pendingFile = (sessionId: string) => path.join(paths().pending, `${safeName(sessionId)}.json`);

export function resumeCommand(sessionId: string, backDir: string): string {
  const f = path.join(backDir, "prompt.txt");
  return `twinjet --resume ${sessionId} "$(cat ${/^[\w./-]+$/.test(f) ? f : "'" + f.replace(/'/g, "'\\''") + "'"})"`;
}
