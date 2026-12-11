import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths.ts";
import { rolloutFiles } from "./usage.ts";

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
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
  const want = real(cwd);
  for (const { f, m } of rolloutFiles(path.join(paths().codexHome, "sessions"))) { // newest first
    if (m < sinceMs) continue;
    try {
      const fd = fs.openSync(f, "r");
      let first = "";
      try {
        const buf = Buffer.alloc(65536);
        for (let pos = 0; pos < 4 * 1024 * 1024 && !first.includes("\n"); ) { // cap 4 MB
          const n = fs.readSync(fd, buf, 0, buf.length, pos);
          if (!n) break;
          first += buf.toString("utf8", 0, n);
          pos += n;
        }
      } finally { fs.closeSync(fd); }
      first = first.split("\n", 1)[0];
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
