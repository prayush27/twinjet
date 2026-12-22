import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isTwinjetPrompt, real } from "./util.ts";

export type ToolEvent = { when: string; tool: string; input: Record<string, unknown>; ok: boolean | null; result: string; cwd?: string };
export type ClaudeSession = {
  user: [string, string][];
  assistant: [string, string][];
  events: ToolEvent[];
  edited: string[];
  todos: unknown[] | null;
  start?: string;
  end?: string;
  summary?: [string, string]; // Claude's own summary from the last time the conversation was compacted
  recap?: [string, string]; // Claude's latest "while you were away" note
  title?: string;
  tokens?: number; // how much the conversation holds, from its latest reply
  slug?: string; // names the plan file
};

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export function rel(p: string, cwd: string): string {
  if (!path.isAbsolute(p)) return p;
  const r = path.relative(real(cwd), real(p));
  return r === ".." || r.startsWith(".." + path.sep) || path.isAbsolute(r) ? p : r;
}

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);

export function parseClaudeTranscript(file: string | undefined, cwd: string): ClaudeSession {
  const s: ClaudeSession = { user: [], assistant: [], events: [], edited: [], todos: null };
  if (!file) return s;
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch { return s; }
  const pending = new Map<string, ToolEvent>();
  let named = false; // a title the user typed beats the automatic one
  for (const line of text.split("\n")) {
    let d: any;
    try { d = JSON.parse(line); } catch { continue; }
    if (!isObj(d) || d.isSidechain) continue; // subagent internals; the main thread has their results
    const when: string = typeof d.timestamp === "string" ? d.timestamp : "";
    if (when) { s.start ??= when; s.end = when; }
    if (typeof d.slug === "string") s.slug = d.slug;
    if (d.type === "custom-title" && typeof d.customTitle === "string") { s.title = d.customTitle; named = true; }
    if (d.type === "ai-title" && typeof d.aiTitle === "string" && !named) s.title = d.aiTitle;
    if (d.subtype === "away_summary" && typeof d.content === "string") s.recap = [when, d.content.trim()];
    const content = d.message?.content;
    if (d.isCompactSummary) { // stored as a user message, but Claude wrote it
      const t = typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => (isObj(b) && typeof b.text === "string" ? b.text : "")).join("\n") : "";
      if (t.trim()) s.summary = [when, t.trim()];
      continue;
    }
    if (d.type === "user") {
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!isObj(b) || b.type !== "tool_result") continue;
          const ev = pending.get(b.tool_use_id);
          if (!ev) continue;
          pending.delete(b.tool_use_id);
          ev.ok = b.is_error ? false : ev.input.run_in_background ? null : true; // started is not finished
          ev.result = Array.isArray(b.content) ? b.content.map((x: any) => x?.text ?? "").join("\n") : typeof b.content === "string" ? b.content : "";
        }
      }
      // Current files carry turnOrigin; older ones origin.kind. With neither, accept plain string content.
      const human = !d.isMeta && (d.origin?.kind === "human" || d.turnOrigin === "human" || (!d.origin && !d.turnOrigin && typeof content === "string"));
      if (human) {
        const raw = typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => isObj(b) && b.type === "text").map((b) => b.text ?? "").join("\n") : "";
        const t = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
        if (t && !isTwinjetPrompt(t)) s.user.push([when, t]); // Twinjet's own prompts are not the user
      }
    } else if (d.type === "assistant" && Array.isArray(content)) {
      const u = d.message.usage;
      const held = (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0);
      if (held) s.tokens = held;
      for (const b of content) {
        if (!isObj(b)) continue;
        if (b.type === "text" && typeof b.text === "string" && b.text.trim()) s.assistant.push([when, b.text.trim()]);
        else if (b.type === "tool_use") {
          const name = String(b.name ?? ""), input = isObj(b.input) ? b.input : {};
          const ev: ToolEvent = { when, tool: name, input, ok: null, result: "", ...(typeof d.cwd === "string" ? { cwd: d.cwd } : {}) };
          s.events.push(ev);
          if (typeof b.id === "string") pending.set(b.id, ev);
          if (name === "TodoWrite" && Array.isArray(input.todos)) s.todos = input.todos;
        }
      }
    }
  }
  // an edit that errored or was declined changed nothing; latest edit last
  const last = new Set<string>();
  for (const e of s.events) {
    const fp = e.input.file_path ?? e.input.notebook_path ?? e.input.path;
    if (typeof fp !== "string" || !EDIT_TOOLS.has(e.tool) || e.ok === false) continue;
    const r = rel(fp, cwd);
    last.delete(r);
    last.add(r);
  }
  s.edited = [...last];
  return s;
}

// Index in s.user of the last human message at or before the first event that touched cwd.
export function taskStartIndex(s: ClaudeSession, cwd: string): number {
  const about = touches(cwd);
  const first = s.events.find(about);
  if (!first) return 0;
  let idx = 0;
  s.user.forEach(([w], i) => { if (w && w <= first.when) idx = i; });
  return idx;
}

// Does this tool call work on the project at cwd? True when it ran inside it or names a path in it.
export function touches(cwd: string): (e: ToolEvent) => boolean {
  const home = os.homedir();
  const forms = [cwd];
  if (cwd === home || cwd.startsWith(home + "/")) forms.push("~" + cwd.slice(home.length));
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // path boundary after cwd: /work/demo must not match /work/demo2
  const re = new RegExp("(?:" + forms.map(esc).join("|") + ")(?=[/\\s\"'\\\\]|$)");
  const root = real(cwd);
  const inside = (p?: string) => !!p && (real(p) + path.sep).startsWith(root + path.sep);
  return (e) => inside(e.cwd) || re.test(JSON.stringify(e.input));
}
