import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { paths } from "./paths.ts";
import { codexBudget } from "./usage.ts";
import { loadConfig, setThreshold, toggleNeverHandoff } from "./config.ts";
import { readRuns, real, resumeCommand, when } from "./util.ts";
import { buildHandoff } from "./handoff.ts";

export const HELP = `Twinjet: two engines, zero downtime. Type twinjet where you'd type claude.

  twinjet                       start Claude Code; offers Codex near the limit
  twinjet status                usage of recent Claude sessions, Codex, threshold
  twinjet handoff --preview     print the handoff for this folder (tests not run)
  twinjet handoff now           build the handoff now (tests run), print its folder
  twinjet config threshold N    switch prompt at N% used, 90 to 99 (default 95)
  twinjet config never-handoff  turn handoffs off (or back on) for this folder
  twinjet doctor                check claude, codex, node, git, skills, status line
  twinjet help                  this text

Any other arguments go straight to Claude, e.g. twinjet --model sonnet.
Run claude --help to see Claude's own flags.
`;

// Newest first, only runs updated within maxAgeMs.
const readRunsRecent = (maxAgeMs: number) =>
  readRuns().filter((r) => typeof r.cwd === "string" && Date.now() - r.updatedAt <= maxAgeMs).sort((a, b) => b.updatedAt - a.updatedAt);

export function status(): string {
  const lines: string[] = [];
  const runs = readRunsRecent(24 * 3600e3);
  if (!runs.length) lines.push("No Claude sessions recorded yet.");
  for (const r of runs) {
    const parts = [path.basename(r.cwd) || r.cwd];
    if (r.fiveHour) parts.push(`Claude 5-hour ${Math.round(r.fiveHour.pct)}% (resets ${when(r.fiveHour.resetsAt)})`);
    if (r.sevenDay) parts.push(`weekly ${Math.round(r.sevenDay.pct)}%`);
    lines.push(parts.join("  "));
  }
  let pend: string[] = [];
  try { pend = fs.readdirSync(paths().pending).filter((n) => n.endsWith(".json")); } catch {}
  for (const n of pend) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(paths().pending, n), "utf8"));
      lines.push(`Switch back pending: ${path.basename(p.cwd)} after ${when(p.resetsAt)}: ${resumeCommand(p.sessionId, p.backDir)}`);
    } catch {}
  }
  const cx = codexBudget();
  lines.push(cx ? `Codex: ${Math.min(100, Math.max(0, Math.round(100 - cx.pct)))}% left` : "Codex: unknown");
  lines.push(`Threshold: ${loadConfig().threshold}%`);
  return lines.join("\n") + "\n";
}

export async function handoff(mode: string | undefined): Promise<number> {
  if (mode !== "--preview" && mode !== "now") {
    process.stderr.write("usage: twinjet handoff --preview | now\n");
    return 1;
  }
  const cwd = process.cwd();
  const run = readRunsRecent(Infinity).find((r) => real(r.cwd) === real(cwd));
  if (!run) console.log("No Claude session recorded for this folder; using git and tests only.");
  let dir: string;
  try {
    ({ dir } = await buildHandoff({ from: "claude", to: "codex", cwd, sessionPath: run?.transcriptPath, runTests: mode === "now" }));
  } catch (e) {
    process.stderr.write(`twinjet: ${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
  console.log(mode === "now" ? dir : fs.readFileSync(path.join(dir, "HANDOFF.md"), "utf8"));
  return 0;
}

export function configCmd(args: string[]): number {
  if (args[0] === "never-handoff" && args.length === 1) {
    const dir = real(process.cwd());
    console.log(`Never hand off from ${dir}: ${toggleNeverHandoff(dir) ? "on" : "off"}`);
    return 0;
  }
  if (args[0] !== "threshold" || args.length !== 2) {
    process.stderr.write("usage: twinjet config threshold N | never-handoff\n");
    return 1;
  }
  const n = Number(args[1]);
  try {
    setThreshold(n);
  } catch {
    process.stderr.write("threshold must be a whole number between 90 and 99\n");
    return 1;
  }
  console.log(`Threshold set to ${n}%`);
  return 0;
}

export function doctor(): number {
  let failed = false;
  const out = (level: string, msg: string) => console.log(`${level.padEnd(4)} ${msg}`);
  const ver = (bin: string) => {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 5000 });
    return r.error || r.status !== 0 ? undefined : (r.stdout.trim().split("\n")[0] || "version unknown");
  };
  for (const [bin, need] of [["claude", true], ["codex", true], ["git", true]] as const) {
    const v = ver(bin);
    if (v) out("ok", `${bin} ${v}`);
    else { out("fail", `${bin} not found on PATH`); failed ||= need; }
  }
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (maj > 22 || (maj === 22 && min >= 18)) out("ok", `node ${process.versions.node}`);
  else { out("fail", `node ${process.versions.node}; Twinjet needs 22.18 or newer`); failed = true; }
  const skills = path.join(paths().codexHome, "skills");
  if (fs.existsSync(skills)) out("ok", `${skills} exists`);
  else out("warn", `${skills} not found; Codex will not see Claude skills copied into it`);
  for (const f of ["settings.json", "settings.local.json"]) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(process.cwd(), ".claude", f), "utf8")).statusLine)
        out("ok", "project status line found; Twinjet will wrap it");
    } catch {}
  }
  return failed ? 1 : 0;
}
