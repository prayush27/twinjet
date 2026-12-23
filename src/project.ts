// What an engine learned about a project before the switch: rules, memory notes, past sessions, plans, guards.
// The other engine can't see any of it. Everything here was already written down, so gathering it needs no AI call.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onlyAbout, parseClaudeTranscript, touches, type ClaudeSession } from "./claudeTranscript.ts";
import { codexSessionsIn, parseCodexRollout } from "./codexRollout.ts";
import { label, type Engine } from "./engines.ts";
import { sh } from "./evidence.ts";
import { paths } from "./paths.ts";
import { loadConfig, neverHere } from "./config.ts";
import { redact } from "./redact.ts";
import { real } from "./util.ts";

const MAX_SESSIONS = 12;
const MAX_TRANSCRIPT = 64 * 1024 * 1024;
const PROJECT_CAP = 16_000; // about 4k tokens: longer briefs cost more without helping more
const clip = (t: string, n: number) => { const s = t.trim(); return s.length <= n ? s : s.slice(0, n).trimEnd() + " ..."; };
const day = (iso?: string) => (iso ? iso.slice(0, 10) : "unknown date");
const flat = (t: string) => t.replace(/\s+/g, " ").trim();
const read = (f: string) => { try { return redact(fs.readFileSync(f, "utf8")); } catch { return ""; } };
const json = (f: string): any => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return undefined; } };

export const projectRoot = (cwd: string) => real(gitRoots(cwd)?.top ?? cwd);
// The home folder, or one above it, is where chats about everything pile up. It is never one project.
export const notAProject = (dir: string) => inside(real(os.homedir()), real(dir));
function gitRoots(cwd: string): { top: string; main: string } | undefined {
  const g = (...a: string[]) => { const r = sh(["git", ...a], cwd, 10000, { stderr: false }); return r.code === 0 ? r.out.trim() : ""; };
  const top = g("rev-parse", "--show-toplevel");
  if (!top || notAProject(top)) return undefined; // a home folder kept in git (dotfiles) is not the project
  const common = path.resolve(cwd, g("rev-parse", "--git-common-dir") || ".git");
  return { top, main: path.basename(common) === ".git" ? path.dirname(common) : top }; // a worktree shares its main checkout's memory
}
// Claude Code names a project's folder after its path, with every other character turned into "-".
export const claudeSlug = (dir: string) => dir.replace(/[^A-Za-z0-9]/g, "-");

// ------------------------------------------------------------ rules
const inside = (p: string, dir: string) => (p + path.sep).startsWith(dir + path.sep);

// Replaces @file imports with the file's text, like Claude does. Only text files in the project or Claude's folder.
function expand(text: string, file: string, roots: string[], depth = 0, seen = new Set<string>()): string {
  if (depth >= 4) return text;
  let fence = false;
  return text.split("\n").map((line) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return line;
    return line.replace(/(^|\s)@((?:~\/|\.{0,2}\/)?[\w./-]+\.(?:md|mdx|txt))\b/g, (all, pre, p) => {
      const f = real(p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : path.resolve(path.dirname(file), p));
      if (seen.has(f) || !roots.some((r) => inside(f, real(r)))) return all;
      const body = read(f);
      return body ? `${pre}${p}:\n${expand(body, f, roots, depth + 1, new Set([...seen, f]))}\n` : all;
    });
  }).join("\n");
}

function mdFiles(dir: string, out: string[] = []): string[] {
  let es: fs.Dirent[] = [];
  try { es = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)); } catch {}
  for (const e of es) if (out.length < 40) {
    if (e.isDirectory()) mdFiles(path.join(dir, e.name), out);
    else if (e.isFile() && e.name.endsWith(".md")) out.push(path.join(dir, e.name));
  }
  return out;
}

// Every rules file either engine follows here: [name to show, text]. The project's own come first, personal ones last.
export function rulesFor(cwd: string, root?: string): [file: string, text: string][] {
  const p = paths();
  const out: [string, string][] = [], seen = new Set<string>();
  const add = (f: string, name: string) => {
    const r = real(f);
    if (seen.has(r)) return;
    seen.add(r); // CLAUDE.md is often a link to AGENTS.md
    const body = read(f);
    if (body.trim()) out.push([name, expand(body, r, [root ?? cwd, p.claudeHome], 0, new Set([r])).trim()]);
  };
  const dirs = [cwd];
  if (root) for (let d = real(cwd), top = real(root); d !== top && inside(d, top); ) dirs.push((d = path.dirname(d)));
  for (const d of dirs) {
    for (const f of ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.override.md", "AGENTS.md"]) add(path.join(d, f), path.relative(real(cwd), path.join(real(d), f)));
    for (const f of mdFiles(path.join(d, ".claude", "rules"))) add(f, path.relative(real(cwd), real(f)));
  }
  add(path.join(p.claudeHome, "CLAUDE.md"), "your personal CLAUDE.md");
  for (const f of mdFiles(path.join(p.claudeHome, "rules"))) add(f, `your personal rule ${path.basename(f)}`);
  add(path.join(p.codexHome, "AGENTS.md"), "your personal AGENTS.md");
  return out;
}

// ------------------------------------------------------------ guards
// What the user told Claude never to do, and the commands Claude ran by itself around each edit.
export function guards(cwd: string, root?: string): string[] {
  const deny = new Set<string>(), hooks = new Set<string>();
  for (const f of [...new Set([cwd, root ?? cwd])].flatMap((d) => [path.join(d, ".claude", "settings.json"), path.join(d, ".claude", "settings.local.json")]).concat(path.join(paths().claudeHome, "settings.json"))) {
    const s = json(f);
    if (Array.isArray(s?.permissions?.deny)) for (const x of s.permissions.deny) if (typeof x === "string") deny.add(x);
    if (inside(real(f), real(root ?? cwd))) for (const ev of ["PreToolUse", "PostToolUse", "Stop"]) for (const g of Array.isArray(s?.hooks?.[ev]) ? s.hooks[ev] : [])
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) if (typeof h?.command === "string") hooks.add(`${ev}${g.matcher ? ` (${g.matcher})` : ""}: \`${clip(flat(h.command), 200)}\``);
  }
  return [
    ...(deny.size ? [`- The user blocked Claude Code from these. Do not do them either: ${[...deny].slice(0, 40).map((d) => `\`${d}\``).join(", ")}`] : []),
    ...(hooks.size ? ["- These project hooks ran by themselves in Claude Code and do not run for you. Run the checks yourself:", ...[...hooks].slice(0, 15).map((h) => `  - ${h}`)] : []),
  ].map(redact);
}

// ------------------------------------------------------------ memory
export function memoryNotes(cwd: string): { name: string; text: string; age: string }[] {
  const roots = gitRoots(cwd);
  const root = real(roots?.main ?? cwd);
  if (notAProject(root)) return []; // notes filed under the home folder are about everything, not one project
  const custom = json(path.join(paths().claudeHome, "settings.json"))?.autoMemoryDirectory;
  if (typeof custom === "string") return []; // shortcut: one custom folder can mix projects; support it when someone asks
  const dir = path.join(paths().claudeHome, "projects", claudeSlug(root), "memory");
  // Claude started in a parent folder files its notes there. Take only project notes that name this folder.
  const forms = [root, "~" + root.slice(real(os.homedir()).length)].map((x) => new RegExp(x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w-])"));
  const above = parents(root).flatMap((d) => mdFiles(path.join(paths().claudeHome, "projects", claudeSlug(d), "memory")))
    .filter((f) => { const t = read(f); return path.basename(f) !== "MEMORY.md" && /^\s*type:\s*project\s*$/m.test(t) && forms.some((r) => r.test(t)); });
  // Folders whose names differ only in punctuation or non-English letters share one notes folder: then we can't tell whose notes these are.
  const shared = [...new Set((() => { try { return fs.readdirSync(path.dirname(dir)).filter((n) => n.endsWith(".jsonl")); } catch { return []; } })().map((n) => startCwd(path.join(path.dirname(dir), n))))].some((c) => c !== undefined && real(c) !== root && claudeSlug(real(c)) === claudeSlug(root));
  return [...(shared ? [] : mdFiles(dir)), ...above].map((f) => ({ name: above.includes(f) ? path.basename(f) : path.relative(dir, f), text: read(f).trim(), age: day((() => { try { return fs.statSync(f).mtime.toISOString(); } catch { return ""; } })()) }))
    .filter((n) => n.text).sort((a, b) => (a.name === "MEMORY.md" ? -1 : b.name === "MEMORY.md" ? 1 : a.age < b.age ? 1 : -1));
}

// Paths a note mentions in backticks that no longer exist in the project.
function missingFiles(text: string, root: string): string[] {
  const named = new Set([...text.matchAll(/`((?:[\w.-]+\/)+[\w.-]+\.\w{1,5})`/g)].map((m) => m[1]));
  return [...named].filter((f) => !fs.existsSync(path.join(root, f))).slice(0, 5);
}

// Sentences where the user set a rule or picked an option. Never permissions: a yes given to one AI is not a yes for the other.
const CHOICE = /\b(don'?t|do not|never|always|must|instead of|rather than|we decided|i decided|let'?s (?:go with|use|keep|not)|keep it|stick with|no need (?:to|for)|not use|i prefer|make sure)\b/i;
export function decisions(said: [string, string][]): [string, string][] {
  const out = new Map<string, string>();
  for (const [w, t] of said) for (const x of redact(t).split(/(?<=[.!?])\s+|\n+/)) {
    const s = flat(x);
    if (s.length >= 15 && s.length <= 240 && !s.endsWith("?") && CHOICE.test(s) && !/permission|approv|\bask(?:ing)? me\b/i.test(s)) { out.delete(s); out.set(s, w); }
  }
  return [...out].slice(-12).map(([s, w]) => [w, s]);
}

// ------------------------------------------------------------ past sessions
export type Past = { id: string; when: string; title: string; asked: string; ended: string; edits: number; summary?: string; said?: [string, string][] };

// The folder a Claude session was started in, from the top of its file.
export function startCwd(file: string): string | undefined {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(65536), n = fs.readSync(fd, buf, 0, buf.length, 0);
      const m = buf.toString("utf8", 0, n).match(/"cwd":("(?:[^"\\]|\\.)*")/);
      return m ? JSON.parse(m[1]) : undefined;
    } finally { fs.closeSync(fd); }
  } catch { return undefined; }
}

// Did this session work in a folder where the user turned Twinjet off?
export function offLimits(s: Pick<ClaudeSession, "events"> | undefined, root: string): boolean {
  if (!s || !loadConfig().neverHandoff.length) return false;
  const dirs = new Set(s.events.flatMap((e) => { const p = e.input.file_path ?? e.input.notebook_path; return typeof p === "string" && path.isAbsolute(p) ? [path.dirname(p)] : e.cwd ? [e.cwd] : []; }));
  return [...dirs].some((d) => inside(real(d), real(root)) && neverHere(d));
}

const rootCache = new Map<string, string>();
const rootOf = (dir: string) => { let r = rootCache.get(dir); if (r === undefined) rootCache.set(dir, (r = projectRoot(dir))); return r; };
// Is `dir` this project, or a folder inside the same repo?
export const samePlace = (dir: string, want: string) => { const d = real(dir); return d === want || (inside(d, want) && fs.existsSync(path.join(want, ".git")) && rootOf(d) === want); };

// Claude sessions started in this project, newest first. In a repo, a session started in a subfolder counts too.
export function claudeSessionsIn(cwd: string): { f: string; m: number }[] {
  const all = path.join(paths().claudeHome, "projects"), want = real(cwd), slug = claudeSlug(want);
  let dirs = [slug];
  if (!notAProject(want) && fs.existsSync(path.join(want, ".git"))) try { dirs = fs.readdirSync(all).filter((d) => d === slug || d.startsWith(slug + "-")); } catch {}
  return dirs.flatMap((d) => sessionsInFolder(path.join(all, d), want)).sort((a, b) => b.m - a.m);
}
function sessionsInFolder(dir: string, want: string): { f: string; m: number }[] {
  let names: string[] = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")); } catch {}
  // two folders can share one name here (my-app and my/app), so the session itself must agree
  const mine = (f: string) => { const c = startCwd(f); return c === undefined || samePlace(c, want); };
  return names.flatMap((n) => { try { const st = fs.statSync(path.join(dir, n)); return st.size && mine(path.join(dir, n)) ? [{ f: path.join(dir, n), m: st.mtimeMs }] : []; } catch { return []; } });
}

// The folders above a project, up to and including home. Empty for projects outside home.
function parents(root: string): string[] {
  const home = real(os.homedir()), out: string[] = [];
  if (!inside(root, home)) return out;
  for (let d = root; d !== home; ) out.push((d = path.dirname(d)));
  return out;
}

// Claude sessions started in a folder above this one that worked here. They cover other projects too,
// so only the messages around the work in this folder are used, never the title or summary.
function fromAbove(cwd: string, skipId: string | undefined, room: number): Past[] {
  const root = real(cwd), home = real(os.homedir());
  const about = touches(cwd), out: Past[] = [];
  const files = parents(root).flatMap((d) => claudeSessionsIn(d)).sort((a, b) => b.m - a.m).slice(0, 40);
  for (const { f } of files) {
    if (out.length >= room) break;
    if (skipId && f.includes(skipId)) continue;
    let raw: Buffer;
    try { if (fs.statSync(f).size > MAX_TRANSCRIPT) continue; raw = fs.readFileSync(f); } catch { continue; }
    if (!raw.includes(root) && !raw.includes("~" + root.slice(home.length))) continue; // cheap check before parsing
    const s = parseClaudeTranscript(f, cwd);
    const edits = s.edited.filter((x) => !path.isAbsolute(x));
    const last = s.events.filter(about).at(-1);
    if (!s.user.length || !last || !edits.length) continue; // only looked at it
    const part = onlyAbout(s, cwd);
    if (!part.user.length) continue;
    const asked = redact(flat(part.user[0][1]));
    const ended = part.assistant.at(-1)?.[1] ?? "";
    out.push({ id: path.basename(f, ".jsonl"), when: last.when, title: clip(asked, 80), asked, ended: redact(flat(ended)), edits: edits.length });
  }
  return out;
}

// The project a session is really about. Claude started in ~ and working on ~/code/app is about ~/code/app.
export function workFolder(s: Pick<ClaudeSession, "events">, cwd: string): string {
  if (gitRoots(cwd)) return cwd;
  const score = new Map<string, number>(), cache = new Map<string, string | undefined>();
  const home = real(os.homedir()), here = real(cwd);
  const top = (dir: string) => {
    for (let d = dir; ; d = path.dirname(d)) {
      if (cache.has(d)) return cache.get(d);
      if (fs.existsSync(path.join(d, ".git"))) { cache.set(dir, d); return d; }
      if (path.dirname(d) === d) { cache.set(dir, undefined); return undefined; }
    }
  };
  s.events.slice(-60).forEach((e, i) => { // recent work counts most, and an edit counts more than a look
    const p = e.input.file_path ?? e.input.notebook_path;
    const cd = typeof e.input.command === "string" ? e.input.command.match(/\bcd\s+(~?\/[^\s;&|"']+|"[^"]+"|'[^']+')/)?.[1]?.replace(/["']/g, "").replace(/^~/, os.homedir()) : undefined;
    const dir = typeof p === "string" && path.isAbsolute(p) ? path.dirname(p) : cd ?? e.cwd;
    const r = dir && top(real(dir));
    // loose files in the folder Claude was started in count for that folder; in ~ only real file edits do
    if (!r && dir && here !== home && inside(real(dir), here)) score.set(cwd, (score.get(cwd) ?? 0) + (1 + i / 10) * (typeof p === "string" && e.tool !== "Read" ? 4 : 1));
    if (r && r !== home) score.set(r, (score.get(r) ?? 0) + (1 + i / 10) * (typeof p === "string" && e.tool !== "Read" ? 4 : 1));
  });
  return [...score].sort((a, b) => b[1] - a[1])[0]?.[0] ?? cwd;
}

export function pastSessions(engine: Engine, cwd: string, skipId?: string): Past[] {
  const out: Past[] = [];
  if (notAProject(cwd)) return out;
  for (const { f } of (engine === "claude" ? claudeSessionsIn(cwd) : codexSessionsIn(cwd)).slice(0, MAX_SESSIONS * 3)) {
    if (out.length >= MAX_SESSIONS) break;
    if (skipId && f.includes(skipId)) continue;
    try { if (fs.statSync(f).size > MAX_TRANSCRIPT) continue; } catch { continue; }
    const s = engine === "claude" ? parseClaudeTranscript(f, cwd) : parseCodexRollout(f);
    if (!s.user.length || ("events" in s && offLimits(s, cwd))) continue; // nobody typed anything: a script or an empty start
    const last = s.assistant.at(-1)?.[1] ?? "";
    const c = "edited" in s ? { title: s.title, recap: s.recap?.[1], edits: s.edited.length } : { title: undefined, recap: undefined, edits: s.patched.length };
    out.push({ id: path.basename(f, ".jsonl"), when: s.end ?? "", title: redact(c.title ?? clip(flat(s.user[0][1]), 80)), asked: redact(flat(s.user[0][1])),
      ended: redact(flat(c.recap ?? last)), edits: c.edits, summary: s.summary && redact(s.summary[1]), said: s.user.slice().reverse() });
  }
  if (engine === "claude" && out.length < MAX_SESSIONS) out.push(...fromAbove(cwd, skipId, MAX_SESSIONS - out.length));
  return out.sort((a, b) => (a.when < b.when ? 1 : -1));
}

// ------------------------------------------------------------ the brief
export type ProjectBrief = { md: string; extra: [file: string, text: string][]; has: { rules: number; notes: number; sessions: number; plan: boolean } };

function whatItIs(cwd: string): string {
  const name = json(path.join(cwd, "package.json"))?.description;
  const readme = ["README.md", "readme.md", "Readme.md", "README.rst", "README"].map((f) => read(path.join(cwd, f))).find(Boolean) ?? "";
  // the first real paragraph: not a heading, badge, image or HTML
  const para = readme.replace(/<!--[\s\S]*?-->/g, "").split(/\n\s*\n/).map((x) => x.trim()).filter((x) => x && !/^(#|\[!|!\[|<|---|```|\|)/.test(x) && x.replace(/[*_`\s]/g, "").length > 25)[0];
  return [typeof name === "string" && name ? `package.json says: "${clip(redact(name), 300)}"` : "", para ? `The README says: "${clip(flat(para), 600)}"` : ""].filter(Boolean).join("\n\n");
}

export function projectBrief(from: Engine, cwd: string, opts: { sessionId?: string; summary?: [string, string]; slug?: string; said?: [string, string][] } = {}): ProjectBrief {
  const F = label(from), said = `**[${from} said]**`;
  const roots = gitRoots(cwd);
  const notes = from === "claude" ? memoryNotes(cwd) : [];
  const past = pastSessions(from, cwd, opts.sessionId);
  const planFile = opts.slug && /^[\w-]+$/.test(opts.slug) ? path.join(paths().claudeHome, "plans", `${opts.slug}.md`) : "";
  const plan = planFile ? read(planFile).trim() : "";
  const extra: [string, string][] = [];
  const L: string[] = [];

  L.push(`# Project so far: \`${path.basename(cwd)}\`\n`);
  L.push(`_What ${F} knew before this handoff. Gathered by Twinjet from files already on this computer; no AI wrote it for this handoff. ` +
    `Lines tagged ${said} were written by ${F} earlier and can be out of date. If the code disagrees, trust the code._\n`);
  const about = whatItIs(cwd);
  L.push("## What this project is\n", about || "No README. See `details/08-project.md` for the files and scripts.", "");

  if (opts.summary) {
    const [w, t] = opts.summary;
    L.push(`## Earlier in this conversation\n`, `The conversation got long, so ${F} summarized its start on ${day(w)}. ${said}\n`, clip(t, 5000), "");
    if (t.length > 5000) { extra.push(["09-earlier-summary.md", t]); L.push("_Full summary: `details/09-earlier-summary.md`_\n"); }
  }
  if (plan) { L.push(`## The plan ${F} was following\n`, `${said}\n`, clip(plan, 4000), ""); if (plan.length > 4000) { extra.push(["12-plan.md", plan]); L.push("_Full plan: `details/12-plan.md`_\n"); } }

  const decided = decisions([...past.filter((p) => p.said).flatMap((p) => p.said!).reverse(), ...(opts.said ?? [])]);
  if (decided.length) L.push("## Choices the user already made\n", "Picked out of the user's own messages by keyword, newest last, so a few may be off. Don't reopen these without asking.\n",
    ...decided.map(([w, x]) => `- **[user said]** ${day(w)}: "${x}"`), "");

  if (notes.length) {
    L.push(`## Notes ${F} saved about this project\n`, `${said}\n`);
    let room = 5000;
    for (const n of notes) {
      const body = n.text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
      if (room < 200) { L.push(`- and more: \`details/10-notes.md\``); break; }
      const shown = clip(body, Math.min(room, 2500));
      const gone = missingFiles(body, roots?.top ?? cwd);
      L.push(`### ${n.name} (saved ${n.age})\n`, ...(gone.length ? [`**[observed]** possibly out of date: it names files that are not here now (${gone.map((g) => `\`${g}\``).join(", ")}).\n`] : []), shown, "");
      room -= shown.length;
    }
    extra.push(["10-notes.md", notes.map((n) => `# ${n.name} (saved ${n.age})\n\n${n.text}`).join("\n\n---\n\n")]);
    L.push("_All notes in full: `details/10-notes.md`_\n");
  }

  if (past.length) {
    L.push(`## Earlier ${F} sessions here, newest first\n`);
    past.forEach((s, i) => {
      L.push(`- **${day(s.when)}: ${clip(s.title, 100)}** (${s.edits} file${s.edits === 1 ? "" : "s"} edited)`);
      if (i < 6) L.push(`  - **[user said]** first: "${clip(s.asked, 220)}"`, ...(s.ended ? [`  - ${said} at the end: "${clip(s.ended, 320)}"`] : []));
    });
    extra.push(["11-past-sessions.md", past.map((s) => `# ${day(s.when)}: ${s.title}\n\nSession ${s.id}\n\n**The user asked first:** ${s.asked}\n\n**${F} at the end:** ${s.ended}${s.summary ? `\n\n**${F}'s own summary:**\n\n${s.summary}` : ""}`).join("\n\n---\n\n")]);
    L.push("\n_More on each: `details/11-past-sessions.md`_\n");
  }

  if (roots) {
    const log = sh(["git", "log", "-15", "--format=%h %ad %s", "--date=short"], cwd, 15000, { stderr: false });
    if (log.code === 0 && log.out.trim()) L.push("## Recent commits\n", "```\n" + redact(log.out.trimEnd()) + "\n```", "");
  }
  let md = L.join("\n");
  if (md.length > PROJECT_CAP) md = md.slice(0, PROJECT_CAP) + "\n\n[cut: the rest is in details/]\n";
  return { md, extra, has: { rules: rulesFor(cwd, roots?.top).length, notes: notes.length, sessions: past.length, plan: !!plan } };
}
