import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths.ts";
import { samePlace } from "./project.ts";
import { isTwinjetPrompt, real } from "./util.ts";
import { rolloutFiles } from "./usage.ts";
import type { Window } from "./tap.ts";

export type CodexSession = {
  path?: string;
  id?: string;
  user: [string, string][];
  assistant: [string, string][];
  calls: { when: string; tool: string; input: string; output: string }[];
  patched: string[];
  // What Codex itself recorded per command and patch, with real exit codes. Empty in older session files.
  items: ({ when: string; command: string; exit: number | null; output: string } | { when: string; files: string[]; ok: boolean; output: string })[];
  summary?: [string, string];
  last?: string;
  end?: string; // the last timestamped line
};

const textOf = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (x && typeof x === "object" && typeof (x as any).text === "string" ? (x as any).text : "")).join("\n") : "";

// File names in an apply_patch body, raw or inside a JSON/JS string (where the line ends with a literal \\n).
export const patchFiles = (body: string) => [...body.matchAll(/\*\*\* (?:Update|Add|Delete) File: (.+?)\s*(?=\\r|\\n|\r|\n|"|`|$)/g)].map((m) => m[1]);

const INJECTED = ["<environment_context>", "<user_instructions>", "<INSTRUCTIONS>", "<user_shell_command>", "# AGENTS.md instructions"];

// Codex sessions started in this folder, newest first.
export function codexSessionsIn(cwd: string, sinceMs = 0): { f: string; m: number }[] {
  const want = real(cwd);
  return rolloutFiles(path.join(paths().codexHome, "sessions")).filter(({ f, m }) => m >= sinceMs && startedIn(f, want));
}
export function findCodexSession(cwd: string, sinceMs: number): string | undefined {
  const want = real(cwd);
  return rolloutFiles(path.join(paths().codexHome, "sessions")).find(({ f, m }) => m >= sinceMs && startedIn(f, want))?.f;
}

// The first line of a session file says where and how it was started.
function metaOf(f: string): any {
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
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))?.payload;
  } catch { return undefined; }
}
// Codex also runs threads of its own: subagents, and one that only names the conversation (that one has no file).
const isSide = (meta: any) => !!meta?.parent_thread_id || (!!meta?.source && typeof meta.source === "object");
export const isUserThread = (f: string | undefined): f is string => !!f && !isSide(metaOf(f));
function startedIn(f: string, want: string): boolean {
  const meta = metaOf(f);
  return typeof meta?.cwd === "string" && !isSide(meta) && samePlace(meta.cwd, want);
}

export function parseCodexRollout(file: string | undefined): CodexSession {
  const s: CodexSession = { user: [], assistant: [], calls: [], patched: [], items: [] };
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
    if (d.type === "compacted" && typeof p.message === "string" && p.message.trim()) { s.summary = [d.timestamp ?? "", p.message.trim()]; continue; }
    const when: string = d.timestamp ?? "", typ = p.type;
    if (typeof d.timestamp === "string" && d.timestamp) s.end = d.timestamp;
    if (d.type === "response_item") {
      if (typ === "message") {
        const t = textOf(p.content).trim();
        if (p.role === "assistant" && t) s.assistant.push([when, t]);
        else if (p.role === "user" && t && !INJECTED.some((x) => t.startsWith(x)) && !isTwinjetPrompt(t)) s.user.push([when, t]);
      } else if (typ === "custom_tool_call" || typ === "function_call" || typ === "local_shell_call") {
        const body = String(p.input ?? p.arguments ?? JSON.stringify(p.action ?? {}));
        const ev = { when, tool: String(p.name ?? typ), input: body, output: "" };
        s.calls.push(ev);
        if (p.call_id) calls.set(p.call_id, ev);
        for (const f of patchFiles(body)) if (!s.patched.includes(f)) s.patched.push(f);
      } else if (typ === "custom_tool_call_output" || typ === "function_call_output") {
        const ev = calls.get(p.call_id);
        if (ev) ev.output = textOf(p.output);
      }
    } else if (d.type === "event_msg" && typ === "item_completed" && p.item?.type === "CommandExecution" && Array.isArray(p.item.command)) {
      const c: string[] = p.item.command.map(String);
      s.items.push({ when, command: c.length >= 3 && /sh$/.test(c[0]) ? c.at(-1)! : c.join(" "), exit: typeof p.item.exit_code === "number" ? p.item.exit_code : null, output: String(p.item.aggregated_output ?? "") });
    } else if (d.type === "event_msg" && typ === "item_completed" && p.item?.type === "FileChange" && p.item.changes && typeof p.item.changes === "object") {
      const files = Object.keys(p.item.changes);
      s.items.push({ when, files, ok: p.item.status === "completed", output: String(p.item.stderr || p.item.stdout || "") });
      for (const f of files) if (p.item.status === "completed" && !s.patched.includes(f)) s.patched.push(f);
    } else if (d.type === "event_msg" && typ === "task_complete" && typeof p.last_agent_message === "string") {
      s.last = p.last_agent_message;
    }
  }
  return s;
}

// The rollout for one thread: its filename ends with -<threadId>.jsonl. Hooks are on the hot path,
// so today's and yesterday's date dirs are tried first, and nothing is stat'ed or sorted.
export function findCodexRolloutById(threadId: string): string | undefined {
  if (!/^[0-9a-f-]{36}$/i.test(threadId)) return undefined;
  const root = path.join(paths().codexHome, "sessions");
  const suffix = `-${threadId}.jsonl`;
  const find = (d: string): string | undefined => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { const hit = find(p); if (hit) return hit; }
      else if (e.name.startsWith("rollout-") && e.name.endsWith(suffix)) return p;
    }
  };
  const day = (ms: number) => { const d = new Date(ms); return path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")); };
  return find(day(Date.now())) ?? find(day(Date.now() - 86400000)) ?? find(root);
}

const TAIL = 256 * 1024;
const WHOLE_MAX = 8 * 1024 * 1024;

// Last token_count with non-null rate_limits, looking only at the file's tail first.
// window_minutes 300 is 5-hour, 10080 is weekly; any other window is ignored.
export function codexLimits(file: string | undefined): { fiveHour?: Window; sevenDay?: Window } {
  const lastLimits = (text: string): any => {
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes("token_count")) continue;
      try {
        const p = JSON.parse(lines[i]).payload;
        if (p?.type === "token_count" && p.rate_limits) return p.rate_limits;
      } catch {} // the tail's first line is usually cut: skip it
    }
  };
  let rl: any;
  try {
    if (file) {
      const fd = fs.openSync(file, "r");
      try {
        const size = fs.fstatSync(fd).size;
        const n = Math.min(size, TAIL);
        const buf = Buffer.alloc(n);
        fs.readSync(fd, buf, 0, n, size - n);
        rl = lastLimits(buf.toString("utf8"));
        if (!rl && size > n && size < WHOLE_MAX) rl = lastLimits(fs.readFileSync(fd, "utf8"));
      } finally { fs.closeSync(fd); }
    }
  } catch {}
  const out: { fiveHour?: Window; sevenDay?: Window } = {};
  for (const w of [rl?.primary, rl?.secondary]) {
    if (typeof w?.used_percent !== "number" || !Number.isFinite(w.resets_at)) continue;
    const key = w.window_minutes === 300 ? "fiveHour" : w.window_minutes === 10080 ? "sevenDay" : undefined;
    if (key) out[key] = { pct: w.used_percent, resetsAt: w.resets_at };
  }
  return out;
}
