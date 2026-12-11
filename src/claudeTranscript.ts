import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type ToolEvent = { when: string; tool: string; input: Record<string, unknown>; ok: boolean | null; result: string };
export type ClaudeSession = {
  user: [string, string][];
  assistant: [string, string][];
  events: ToolEvent[];
  edited: string[];
  todos: unknown[] | null;
  start?: string;
  end?: string;
};

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

// realpath of the nearest existing ancestor, so /tmp and /private/tmp compare equal even for files not on disk.
function real(p: string): string {
  const tail: string[] = [];
  for (let cur = p; ; cur = path.dirname(cur)) {
    try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch {}
    if (path.dirname(cur) === cur) return p;
    tail.push(path.basename(cur));
  }
}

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
  for (const line of text.split("\n")) {
    let d: any;
    try { d = JSON.parse(line); } catch { continue; }
    if (!isObj(d) || d.isSidechain) continue; // subagent internals; the main thread has their results
    const when: string = typeof d.timestamp === "string" ? d.timestamp : "";
    if (when) { s.start ??= when; s.end = when; }
    const content = d.message?.content;
    if (d.type === "user") {
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!isObj(b) || b.type !== "tool_result") continue;
          const ev = pending.get(b.tool_use_id);
          if (!ev) continue;
          pending.delete(b.tool_use_id);
          ev.ok = !b.is_error;
          ev.result = Array.isArray(b.content) ? b.content.map((x: any) => x?.text ?? "").join("\n") : typeof b.content === "string" ? b.content : "";
        }
      }
      // Current files carry turnOrigin; older ones origin.kind. With neither, accept plain string content.
      const human = !d.isMeta && (d.origin?.kind === "human" || d.turnOrigin === "human" || (!d.origin && !d.turnOrigin && typeof content === "string"));
      if (human) {
        const raw = typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => isObj(b) && b.type === "text").map((b) => b.text ?? "").join("\n") : "";
        const t = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
        if (t) s.user.push([when, t]);
      }
    } else if (d.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (!isObj(b)) continue;
        if (b.type === "text" && typeof b.text === "string" && b.text.trim()) s.assistant.push([when, b.text.trim()]);
        else if (b.type === "tool_use") {
          const name = String(b.name ?? ""), input = isObj(b.input) ? b.input : {};
          const ev: ToolEvent = { when, tool: name, input, ok: null, result: "" };
          s.events.push(ev);
          if (typeof b.id === "string") pending.set(b.id, ev);
          const fp = input.file_path ?? input.notebook_path ?? input.path;
          if (typeof fp === "string" && EDIT_TOOLS.has(name)) {
            const r = rel(fp, cwd);
            s.edited = s.edited.filter((x) => x !== r);
            s.edited.push(r);
          }
          if (name === "TodoWrite" && Array.isArray(input.todos)) s.todos = input.todos;
        }
      }
    }
  }
  return s;
}

// Index in s.user of the last human message at or before the first event that touched cwd.
export function taskStartIndex(s: ClaudeSession, cwd: string): number {
  const home = os.homedir();
  const forms = [cwd];
  if (cwd === home || cwd.startsWith(home + "/")) forms.push("~" + cwd.slice(home.length));
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // path boundary after cwd: /work/demo must not match /work/demo2
  const re = new RegExp("(?:" + forms.map(esc).join("|") + ")(?=[/\\s\"'\\\\]|$)");
  const first = s.events.find((e) => re.test(JSON.stringify(e.input)));
  if (!first) return 0;
  let idx = 0;
  s.user.forEach(([w], i) => { if (w && w <= first.when) idx = i; });
  return idx;
}
