import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths.ts";
import { real } from "./util.ts";
import { rolloutFiles } from "./usage.ts";
import type { Window } from "./tap.ts";

export type CodexSession = {
  path?: string;
  id?: string;
  user: [string, string][];
  assistant: [string, string][];
  calls: { when: string; tool: string; input: string; output: string }[];
  patched: string[];
  last?: string;
};

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === "object" && typeof (x as any).text === "string" ? (x as any).text : "")).join("\n") : "";

const INJECTED = ["<environment_context>", "<user_instructions>", "<INSTRUCTIONS>", "<user_shell_command>", "# AGENTS.md instructions"];

export function findCodexSession(cwd: string, sinceMs: number): string | undefined {
  const want = real(cwd);
  for (const { f, m } of rolloutFiles(path.join(paths().codexHome, "sessions"))) { // newest first
    if (m < sinceMs) continue;
    try {
      const fd = fs.openSync(f, "r");
      const chunks: Buffer[] = [];
      let nl = -1, got = 0;
      try {
        while (got < 4 * 1024 * 1024 && nl < 0) { // cap 4 MB
          const buf = Buffer.alloc(65536);
          const n = fs.readSync(fd, buf, 0, buf.length, got);
          if (!n) break;
          nl = buf.subarray(0, n).indexOf(0x0a);
          chunks.push(buf.subarray(0, nl < 0 ? n : nl));
          got += n;
        }
      } finally { fs.closeSync(fd); }
      const first = Buffer.concat(chunks).toString("utf8");
      const meta = JSON.parse(first)?.payload;
      if (typeof meta?.cwd === "string" && real(meta.cwd) === want) return f;
    } catch {}
  }
}

export function parseCodexRollout(file: string | undefined): CodexSession {
  const s: CodexSession = { user: [], assistant: [], calls: [], patched: [] };
  if (!file) return s;
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch { return s; }
  s.path = file;
  s.id = path.basename(file).match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i)?.[1];
  const calls = new Map<string, CodexSession["calls"][number]>();
  for (const line of text.split("\n")) {
    let d: any;
    try { d = JSON.parse(line); } catch { continue; }
    const p = d?.payload;
    if (!p || typeof p !== "object") continue;
    const when: string = d.timestamp ?? "", typ = p.type;
    if (d.type === "response_item") {
      if (typ === "message") {
        const t = textOf(p.content).trim();
        if (p.role === "assistant" && t) s.assistant.push([when, t]);
        else if (p.role === "user" && t && !INJECTED.some((x) => t.startsWith(x))) s.user.push([when, t]);
      } else if (typ === "custom_tool_call" || typ === "function_call" || typ === "local_shell_call") {
        const body = String(p.input ?? p.arguments ?? JSON.stringify(p.action ?? {}));
        const ev = { when, tool: String(p.name ?? typ), input: body, output: "" };
        s.calls.push(ev);
        if (p.call_id) calls.set(p.call_id, ev);
        for (const m of body.matchAll(/\*\*\* (?:Update|Add|Delete) File: ([^\s\\"]+)/g))
          if (!s.patched.includes(m[1])) s.patched.push(m[1]);
      } else if (typ === "custom_tool_call_output" || typ === "function_call_output") {
        const ev = calls.get(p.call_id);
        if (ev) ev.output = textOf(p.output);
      }
    } else if (d.type === "event_msg" && typ === "task_complete" && typeof p.last_agent_message === "string") {
      s.last = p.last_agent_message;
    }
  }
  return s;
}

// The rollout for one thread: its filename ends with -<threadId>.jsonl.
export function findCodexRolloutById(threadId: string): string | undefined {
  return rolloutFiles(path.join(paths().codexHome, "sessions")).find(({ f }) => f.endsWith(`-${threadId}.jsonl`))?.f;
}

// Last token_count with non-null rate_limits; window_minutes 300 is 5-hour, 10080 is weekly.
export function codexLimits(file: string | undefined): { fiveHour?: Window; sevenDay?: Window } {
  let text = "";
  try { if (file) text = fs.readFileSync(file, "utf8"); } catch {}
  let rl: any;
  for (const line of text.split("\n")) {
    if (!line.includes("token_count")) continue;
    try {
      const p = JSON.parse(line).payload;
      if (p?.type === "token_count" && p.rate_limits) rl = p.rate_limits;
    } catch {}
  }
  const out: { fiveHour?: Window; sevenDay?: Window } = {};
  for (const w of [rl?.primary, rl?.secondary]) {
    if (typeof w?.used_percent !== "number" || !Number.isFinite(w.resets_at)) continue;
    const key = w.window_minutes === 300 ? "fiveHour" : w.window_minutes === 10080 ? "sevenDay" : undefined;
    if (key) out[key] = { pct: w.used_percent, resetsAt: w.resets_at };
  }
  return out;
}
