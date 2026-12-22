import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { codexBudget } from "./usage.ts";
import { loadConfig, setThreshold, toggleNeverHandoff } from "./config.ts";
import { readRuns, real, when } from "./util.ts";
import { buildHandoff } from "./handoff.ts";
import { newsFor, sessionFile } from "./catchup.ts";
import { ENGINES, label, launchWiring, other, type Engine } from "./engines.ts";
import { allLedgers, readLedger, updateLedger } from "./ledger.ts";
import { claudeSessionsIn, projectRoot } from "./project.ts";
import { clashes, isInstalled, rcFor } from "./install.ts";
import { codexSessionsIn } from "./codexRollout.ts";

export const HELP = `Twinjet: two engines, zero downtime.

  twinjet install               keep typing claude and codex; Twinjet waits behind them
  twinjet uninstall             undo that
  claude / codex                work as usual; near a limit Twinjet asks before switching
  twinjet switch [claude|codex] move this folder's work to the other one now
                                (inside Claude Code, type: ! twinjet switch)

  twinjet status                limits, and where each one last worked
  twinjet handoff --preview     read what would be handed over; shares nothing
  twinjet config threshold N    ask at N% used, 90 to 99 (default 95)
  twinjet config share          allow or stop catch-ups in this folder
  twinjet config never-handoff  turn Twinjet off (or back on) in this folder
  twinjet doctor                check that everything is set up
  twinjet help                  this text

Without install, run: twinjet claude, or twinjet codex.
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
  const cx = codexBudget();
  lines.push(cx ? `Codex: ${Math.min(100, Math.max(0, Math.round(100 - cx.pct)))}% left` : "Codex: unknown");
  for (const l of allLedgers()) {
    const seen = ENGINES.filter((e) => l.seen[e]).map((e) => `${label(e)} ${when(l.seen[e]!.at / 1000)}`);
    if (seen.length && Math.max(...ENGINES.map((e) => l.seen[e]?.at ?? 0)) > Date.now() - 14 * 86400e3)
      lines.push(`${path.basename(l.root)}: last seen by ${seen.join(", ")}${l.home ? `. Your ${label(l.home.engine)} conversation is waiting: run ${l.home.engine} there` : ""}`);
  }
  lines.push(`Asks at: ${loadConfig().threshold}%`);
  return lines.join("\n") + "\n";
}

export async function handoff(mode: string | undefined): Promise<number> {
  if (mode !== "--preview" && mode !== "now") {
    process.stderr.write("usage: twinjet handoff --preview | now\n");
    return 1;
  }
  const cwd = process.cwd(), root = projectRoot(cwd), l = readLedger(root);
  const from = lastEngine(root), to = other(from);
  const run = readRunsRecent(Infinity).find((r) => real(r.cwd) === real(cwd));
  const file = sessionFile(from, l.seen[from]) ?? (from === "claude" ? run?.transcriptPath || claudeSessionsIn(root)[0]?.f : codexSessionsIn(root)[0]?.f);
  if (!file) console.log(`No ${label(from)} session was found for this folder; using git and tests only.`);
  const mine = sessionFile(to, l.seen[to]);
  let dir: string;
  try {
    ({ dir } = await buildHandoff({ from, to, cwd: root, sessionPath: file, runTests: mode === "now", why: "choice", toSessionPath: mine, since: mine ? l.seen[to] : undefined }));
  } catch (e) {
    process.stderr.write(`twinjet: ${e instanceof Error ? e.message : e}\n`);
    return 1;
  }
  console.log(mode === "now" ? dir : fs.readFileSync(path.join(dir, "HANDOFF.md"), "utf8") + "\n" + fs.readFileSync(path.join(dir, "PROJECT.md"), "utf8"));
  return 0;
}

// The engine that worked here last.
export function lastEngine(root: string): Engine {
  const l = readLedger(root);
  const at = (e: Engine) => Math.max(l.seen[e]?.at ?? 0, (e === "claude" ? claudeSessionsIn(root) : codexSessionsIn(root))[0]?.m ?? 0);
  return at("codex") > at("claude") ? "codex" : "claude";
}

export function configCmd(args: string[]): number {
  if (args[0] === "never-handoff" && args.length === 1) {
    const dir = real(process.cwd());
    console.log(`Never hand off from ${dir}: ${toggleNeverHandoff(dir) ? "on" : "off"}`);
    return 0;
  }
  if (args[0] === "share" && args.length === 1) {
    const root = projectRoot(process.cwd()), on = !ENGINES.some((e) => readLedger(root).share[e] === true);
    updateLedger(root, (l) => { for (const e of ENGINES) l.share[e] = on; });
    console.log(`Catch-ups in ${root}: ${on ? "on" : "off"}`);
    return 0;
  }
  if (args[0] !== "threshold" || args.length !== 2) {
    process.stderr.write("usage: twinjet config threshold N | share | never-handoff\n");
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
  for (const f of ["settings.json", "settings.local.json"]) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(process.cwd(), ".claude", f), "utf8")).statusLine)
        out("ok", "project status line found; Twinjet will wrap it");
    } catch {}
  }
  const rc = rcFor(process.env);
  if (!rc) out("warn", "your shell isn't zsh, bash or fish; run twinjet claude and twinjet codex");
  else if (!isInstalled(rc)) out("warn", "claude and codex don't go through Twinjet yet; run: twinjet install");
  else out("ok", `claude and codex go through Twinjet (${rc.file})`);
  for (const c of rc ? clashes(rc) : []) out("warn", `your own alias "${c}" in ${rc!.file} hides Twinjet`);
  const warn = launchWiring("codex", process.cwd()).warn;
  if (warn) out("warn", warn);
  return failed ? 1 : 0;
}
