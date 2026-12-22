import fs from "node:fs";
import type { Engine } from "./engines.ts";

const TAIL = 512 * 1024;
// Does the session file end between replies? The last thing written must be a finished reply, not a prompt or a tool call.
export function endsIdle(e: Engine, file: string | undefined): boolean {
  if (!file) return true;
  let text = "";
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size, n = Math.min(size, TAIL), buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, size - n);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return true; }
  for (const line of text.split("\n").reverse()) {
    let d: any;
    try { d = JSON.parse(line); } catch { continue; }
    if (e === "codex") {
      const t = d?.payload?.type;
      if (t === "task_complete" || t === "turn_aborted") return true;
      if (t === "task_started" || t === "user_message") return false;
      continue;
    }
    if (d?.isSidechain || d?.isMeta) continue;
    const c = d?.message?.content;
    if (d?.type === "assistant") return d.isApiErrorMessage === true || !(Array.isArray(c) && c.some((b: any) => b?.type === "tool_use"));
    if (d?.type === "user") {
      const s = typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => b?.text ?? "").join("") : "";
      return d.isCompactSummary === true || /^\s*(<bash-|<command-|<local-command|\[Request interrupted)/.test(s);
    }
  }
  return true;
}
