import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { redact } from "./redact.ts";

const MAX_DIFF = 60_000;
const MAX_TEST_OUT = 200_000;
const MARKER = /\b(TODO|FIXME|XXX|HACK)\b/;

export function sh(cmd: string | string[], cwd: string, timeoutMs = 30000, opts: { stderr?: boolean } = {}): { code: number | null; out: string; timedOut: boolean } {
  const [bin, ...args] = typeof cmd === "string" ? ["sh", "-c", cmd] : cmd;
  const r = spawnSync(bin, args, { cwd, timeout: timeoutMs, killSignal: "SIGKILL", encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  if (r.error && !timedOut) return { code: 127, out: String(r.error), timedOut: false };
  return { code: r.status, out: (r.stdout ?? "") + (opts.stderr === false ? "" : r.stderr ?? ""), timedOut };
}

export type GitInfo =
  | { isRepo: false }
  | { isRepo: true; root: string; branch: string; status: string; stat: string; diff: string; untracked: string[]; sessionCommits: string[] };

export function gitInfo(cwd: string, sinceIso?: string, untilIso?: string): GitInfo {
  if (sh(["git", "rev-parse", "--is-inside-work-tree"], cwd).code !== 0) return { isRepo: false };
  // stdout only, and nothing on failure (e.g. `git diff HEAD` in a repo with no commits)
  const g = (...a: string[]) => { const r = sh(["git", ...a], cwd, 60000, { stderr: false }); return r.code === 0 ? r.out : ""; };
  const fmt = ["--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"];
  // no commits yet: HEAD doesn't exist, so show what is staged
  const base = sh(["git", "rev-parse", "--verify", "-q", "HEAD"], cwd).code === 0 ? "HEAD" : "--cached";
  let diff = redact(g("diff", ...fmt, base)); // before the cut: half a key no longer looks like one
  if (diff.length > MAX_DIFF) diff = diff.slice(0, MAX_DIFF) + "\n[diff truncated]";
  const lines = (s: string) => s.split("\n").filter(Boolean);
  return {
    isRepo: true,
    root: g("rev-parse", "--show-toplevel").trim(),
    branch: g("branch", "--show-current").trim() || "(detached)",
    status: g("status", "--short", "--branch").trimEnd(),
    stat: g("diff", ...fmt, base, "--stat").trimEnd(),
    diff,
    untracked: g("ls-files", "-z", "--others", "--exclude-standard").split("\0").filter(Boolean).slice(0, 200),
    sessionCommits: sinceIso ? lines(g("log", `--since=${sinceIso}`, ...(untilIso ? [`--until=${untilIso}`] : []), "--format=%h %s")) : [],
  };
}

export function detectTestCommand(cwd: string): string | undefined {
  const has = (f: string) => existsSync(join(cwd, f));
  const read = (f: string) => { try { return readFileSync(join(cwd, f), "utf8"); } catch { return ""; } };
  if (has("package.json")) {
    try {
      const test: string = JSON.parse(read("package.json")).scripts?.test ?? "";
      if (test && !test.includes("no test specified")) {
        const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lockb") || has("bun.lock") ? "bun" : "npm";
        return pm === "npm" ? "npm test --silent" : `${pm} test`;
      }
    } catch {}
  }
  if (has("Cargo.toml")) return "cargo test";
  if (has("go.mod")) return "go test ./...";
  if (!has("package.json") && (has("pytest.ini") || (has("tests") && statSync(join(cwd, "tests")).isDirectory()) || (has("pyproject.toml") && read("pyproject.toml").includes("pytest")))) return "python3 -m pytest -q";
  if (has("Makefile") && /^test:/m.test(read("Makefile"))) return "make test";
  return undefined;
}

// Async (not sync): on timeout the whole process group must be killed, or grandchildren hold the pipe open.
export async function runTests(cwd: string, enabled: boolean, timeoutMs = 180000): Promise<{ cmd?: string; skipped?: true; code?: number | null; out?: string; secs?: number; timedOut?: boolean }> {
  const cmd = detectTestCommand(cwd);
  if (!cmd) return {};
  if (!enabled) return { cmd, skipped: true };
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", cmd], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let timedOut = false;
    let done = false;
    const add = (b: string) => { out += b; if (out.length > MAX_TEST_OUT * 2) out = out.slice(-MAX_TEST_OUT); };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const killGroup = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} };
    process.once("exit", killGroup); // Twinjet exiting must not orphan the test run
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.removeListener("exit", killGroup);
      resolve({ cmd, code, out: redact(out).slice(-MAX_TEST_OUT), secs: Math.round((Date.now() - start) / 100) / 10, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
      finish(null);
    }, timeoutMs);
    child.on("error", (e) => { out += String(e); finish(127); });
    child.on("close", (code) => finish(code));
  });
}

export function findMarkers(cwd: string, git: GitInfo): [file: string, text: string][] {
  const found: [string, string][] = [];
  if (!git.isRepo) return found;
  let cur = "";
  for (const line of git.diff.split("\n")) {
    if (line.startsWith("+++ ")) cur = line.startsWith("+++ b/") ? line.slice(6) : "";
    else if (line.startsWith("+") && MARKER.test(line)) found.push([cur, line.slice(1).trim()]);
  }
  for (const u of git.untracked) {
    try {
      const p = join(cwd, u);
      const st = lstatSync(p);
      if (!st.isFile() || st.size >= 200_000) continue;
      const buf = readFileSync(p);
      if (buf.includes(0)) continue;
      for (const ln of buf.toString("utf8").split("\n")) if (MARKER.test(ln)) found.push([u, ln.trim()]);
    } catch {}
  }
  return found.slice(0, 50);
}

export function readRules(cwd: string, gitRoot?: string): [file: string, text: string][] {
  const rules: [string, string][] = [];
  for (const root of gitRoot && gitRoot !== cwd ? [cwd, gitRoot] : [cwd]) {
    for (const f of ["CLAUDE.md", ".claude/CLAUDE.md", "AGENTS.md"]) {
      const p = join(root, f);
      try { if (existsSync(p)) rules.push([relative(cwd, p), redact(readFileSync(p, "utf8"))]); } catch {}
    }
  }
  return rules;
}

export function projectFacts(cwd: string): string[] {
  const facts: string[] = [];
  const pj = join(cwd, "package.json");
  if (existsSync(pj)) {
    try {
      const p = JSON.parse(readFileSync(pj, "utf8"));
      facts.push(`**package.json** name: \`${p.name}\``);
      const scripts = Object.entries(p.scripts ?? {});
      if (scripts.length) facts.push("Scripts:\n" + scripts.map(([k, v]) => `- \`${k}\`: \`${v}\``).join("\n"));
      const deps = Object.entries({ ...p.dependencies, ...p.devDependencies }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      if (deps.length) facts.push("Dependencies: " + deps.map(([k, v]) => `${k}@${v}`).join(", "));
    } catch {}
  }
  for (const f of ["pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", "Makefile", "Dockerfile", ".env.example"]) {
    const p = join(cwd, f);
    let body = "";
    try { body = redact(readFileSync(p, "utf8")); } catch {} // missing, or a folder with that name
    if (body) {
      const head = body.slice(0, 4000).split("\n").slice(0, 40).join("\n").trimEnd();
      facts.push(`**${f}** (first 40 lines):\n\`\`\`\n${head}\n\`\`\``);
    }
  }
  const ls = sh(["git", "ls-files"], cwd);
  const files = ls.code === 0 ? ls.out.split("\n").filter(Boolean) : [];
  if (files.length) facts.push(`Tracked files (${files.length}${files.length > 400 ? ", first 400" : ""}):\n\`\`\`\n${files.slice(0, 400).join("\n")}\n\`\`\``);
  return facts.map(redact);
}
