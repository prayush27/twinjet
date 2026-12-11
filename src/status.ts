import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { paths } from "./paths.ts";
import type { RunState } from "./tap.ts";
import { codexBudget } from "./usage.ts";
import { loadConfig, setThreshold } from "./config.ts";
import { buildForward } from "./handoff.ts";

export const HELP = `Twinjet: two engines, zero downtime. Type twinjet where you'd type claude.

  twinjet                       start Claude Code; offers Codex near the limit
  twinjet status                usage of recent Claude sessions, Codex, threshold
  twinjet handoff --preview     print the handoff for this folder (tests not run)
  twinjet handoff now           build the handoff now (tests run), print its folder
  twinjet config threshold N    switch prompt at N% used, 90 to 99 (default 95)
  twinjet doctor                check claude, codex, node, git, skills, status line
  twinjet help                  this text

Any other arguments go straight to Claude, e.g. twinjet --model sonnet.
Run claude --help to see Claude's own flags.
`;

// Newest first, only runs updated within maxAgeMs.
function readRunsRecent(maxAgeMs: number): RunState[] {
  const out: RunState[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(paths().runs).filter((n) => n.endsWith(".json")); } catch {}
  for (const n of names) {
    try {
      const r: RunState = JSON.parse(fs.readFileSync(path.join(paths().runs, n), "utf8"));
      if (typeof r.cwd === "string" && Date.now() - r.updatedAt <= maxAgeMs) out.push(r);
    } catch {}
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

const clock = (epochSec: number) => new Date(epochSec * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function status(): string {
  const lines: string[] = [];
  const runs = readRunsRecent(24 * 3600e3);
  if (!runs.length) lines.push("No Claude sessions recorded yet.");
  for (const r of runs) {
    const parts = [path.basename(r.cwd) || r.cwd];
    if (r.fiveHour) parts.push(`Claude 5-hour ${Math.round(r.fiveHour.pct)}% (resets ${clock(r.fiveHour.resetsAt)})`);
    if (r.sevenDay) parts.push(`weekly ${Math.round(r.sevenDay.pct)}%`);
    lines.push(parts.join("  "));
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
  const real = (d: string) => { try { return fs.realpathSync(d); } catch { return d; } };
  const run = readRunsRecent(Infinity).find((r) => real(r.cwd) === real(cwd));
  if (!run) console.log("No Claude session recorded for this folder; using git and tests only.");
  let dir: string;
  try {
    ({ dir } = await buildForward({ cwd, transcriptPath: run?.transcriptPath, runTests: mode === "now" }));
  } catch (e) {
    process.stderr.write(`twinjet: ${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
  console.log(mode === "now" ? dir : fs.readFileSync(path.join(dir, "HANDOFF.md"), "utf8"));
  return 0;
}

export function configCmd(args: string[]): number {
  if (args[0] !== "threshold" || args.length !== 2) {
    process.stderr.write("usage: twinjet config threshold N\n");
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
