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
  cwd?: string; // where the session was started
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
  const calls = new Map<string, ToolEvent>();
  let named = false; // a title the user typed beats the automatic one
  for (const line of text.split("\n")) {
    let d: any;
    try { d = JSON.parse(line); } catch { continue; }
    if (!isObj(d) || d.isSidechain) continue; // subagent internals; the main thread has their results
    const when: string = typeof d.timestamp === "string" ? d.timestamp : "";
    if (when) { s.start ??= when; s.end = when; }
    if (typeof d.cwd === "string") s.cwd ??= d.cwd;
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
          const again = typeof b.id === "string" ? calls.get(b.id) : undefined;
          if (again) { again.input = input; continue; } // Claude can log one call twice, the second time as it really ran
          const ev: ToolEvent = { when, tool: name, input, ok: null, result: "", ...(typeof d.cwd === "string" ? { cwd: d.cwd } : {}) };
          s.events.push(ev);
          if (typeof b.id === "string") { pending.set(b.id, ev); calls.set(b.id, ev); }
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

// A session started outside the project (say, in ~) can cover several projects. Keeps only the exchanges that
// worked on this one: a message, the reply, and the tool calls that touched it. `live`: the user is switching right
// now, so what they said last belongs to it too.
export function onlyAbout(s: ClaudeSession, cwd: string, live = false): ClaudeSession {
  const root = real(cwd);
  if (!s.cwd || (real(s.cwd) + path.sep).startsWith(root + path.sep)) return s;
  const about = touches(cwd);
  const starts = s.user.map(([w]) => w);
  const slot = (w: string) => { let i = -1; for (let k = 0; k < starts.length && starts[k] <= w; k++) i = k; return i; };
  const used = new Map<number, boolean>(); // exchange -> did its tool calls touch the project
  for (const e of s.events) { const i = slot(e.when); used.set(i, (used.get(i) ?? false) || about(e)); }
  const keep = (i: number): boolean => {
    if (used.has(i)) return used.get(i)!;
    let before = i - 1, after = i + 1; // only talk: keep it when the work on both sides is about this project
    while (before >= 0 && !used.has(before)) before--;
    while (after < starts.length && !used.has(after)) after++;
    return used.get(before) === true && (after < starts.length ? used.get(after) === true : live);
  };
  return { ...s, user: s.user.filter((_, i) => keep(i)), assistant: s.assistant.filter(([w]) => keep(slot(w))), events: s.events.filter((e) => keep(slot(e.when)) && about(e)),
    edited: s.edited.filter((f) => !path.isAbsolute(f)), todos: null, summary: undefined, recap: undefined, title: undefined, slug: undefined };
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
