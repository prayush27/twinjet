import fs from "node:fs";
import path from "node:path";
import type { ToolEvent } from "./claudeTranscript.ts";

const CLAUDE_ONLY = ["Agent(", "subagent", "Task tool", "mcp__", "TodoWrite", "AskUserQuestion"];

// Claude Code features a skill relies on that Codex does not have.
export function claudeOnlyHints(text: string): string[] {
  const low = text.toLowerCase();
  return CLAUDE_ONLY.filter((w) => low.includes(w.toLowerCase()));
}

// Every <root>/**/skills/<name>/SKILL.md, at most `depth` levels down.
function findInCache(dir: string, name: string, depth: number, out: string[]): string[] {
  if (depth < 0) return out;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (e.name === "skills" && fs.existsSync(path.join(p, name, "SKILL.md"))) out.push(path.join(p, name, "SKILL.md"));
    findInCache(p, name, depth - 1, out);
  }
  return out;
}

const mtime = (p: string) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };

function resolveSkill(full: string, claudeHome: string): string | undefined {
  const i = full.indexOf(":");
  const plugin = i >= 0 ? full.slice(0, i) : "", name = full.slice(i + 1);
  if (!name || name.includes("/") || name.includes("..")) return undefined;
  const own = path.join(claudeHome, "skills", name, "SKILL.md");
  if (fs.existsSync(own)) return own;
  const all = findInCache(path.join(claudeHome, "plugins", "cache"), name, 8, []);
  // two plugins can ship a skill with the same name: prefer the one under the named plugin
  const mine = all.filter((p) => plugin && p.split(path.sep).includes(plugin));
  return (mine.length ? mine : all).sort((a, b) => mtime(b) - mtime(a))[0];
}

export function usedSkills(events: ToolEvent[], claudeHome: string): { name: string; path?: string; claudeOnly: string[] }[] {
  const out: { name: string; path?: string; claudeOnly: string[] }[] = [];
  for (const ev of events) {
    const name = ev.tool === "Skill" ? ev.input.skill : undefined;
    if (typeof name !== "string" || !name || out.some((s) => s.name === name)) continue;
    const p = resolveSkill(name, claudeHome);
    let text = "";
    try { if (p) text = fs.readFileSync(p, "utf8"); } catch {}
    out.push(p ? { name, path: p, claudeOnly: claudeOnlyHints(text) } : { name, claudeOnly: [] });
  }
  return out;
}
