// A photo of the project's files at one moment, so "what changed while you were away" is exact even when
// nothing was committed. Stored in Twinjet's own git folder: the project's .git, index and stash are never written.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { ensureDirs, paths } from "./paths.ts";
import { redact } from "./redact.ts";
import { logError, real } from "./util.ts";

const SECRET_FILES = [".env", ".env.*", "!.env.example", "*.pem", "*.key", "*.p12", "id_rsa*", "id_ed25519*", ".npmrc", ".netrc", "credentials.json", ".envrc", "*.tfvars", "*.tfstate", ".git-credentials", ".pypirc", "*.pfx", "*.jks", "*.keystore", "*.kdbx"];
const GLOBS = SECRET_FILES.filter((f) => !f.startsWith("!"));
export const isSecretFile = (f: string) => { const b = path.basename(f); return b !== ".env.example" && GLOBS.some((g) => new RegExp("^" + g.replace(/\./g, "\\.").replace(/\*/g, ".*") + "$").test(b)); };
// Everything in the repo except files that usually hold secrets, even when they are tracked.
export const NO_SECRETS = ["--", ":(top)", ...GLOBS.map((g) => `:(top,exclude,glob)**/${g}`)];
const HEAVY = ["node_modules/", ".venv/", "venv/", "__pycache__/", ".next/", "target/", "dist/", "build/", ".DS_Store"];
const BIG_FILE = 5 * 1024 * 1024;
const MAX_UNTRACKED = 5000;
const MAX_DIFF = 60_000;

export type Change = { status: string; file: string };
export type Changes = { files: Change[]; stat: string; diff: string };

export const projectKey = (dir: string) => `${path.basename(dir).replace(/[^\w.-]/g, "_")}-${createHash("sha1").update(real(dir)).digest("hex").slice(0, 10)}`;

// Git variables from the caller (a hook, a rebase) would point these commands at the wrong repo.
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return { ...env, GIT_OPTIONAL_LOCKS: "0", ...extra };
}
function git(cwd: string, args: string[], env = cleanEnv(), timeout = 20000): string | undefined {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
}

function open(cwd: string): { root: string; dir: string; env: NodeJS.ProcessEnv; repoGit?: string } | undefined {
  const top = git(cwd, ["rev-parse", "--show-toplevel"])?.trim();
  const root = top || real(cwd);
  if ((real(os.homedir()) + path.sep).startsWith(real(root).replace(/\/$/, "") + path.sep)) return undefined; // never photograph a home folder
  ensureDirs();
  const dir = path.join(paths().snapshots, projectKey(root));
  if (!fs.existsSync(path.join(dir, "HEAD"))) {
    const format = (top && git(cwd, ["rev-parse", "--show-object-format"])?.trim()) || "sha1";
    if (git(root, ["init", "-q", "--bare", `--object-format=${format}`, "--template=", dir]) === undefined) return undefined;
  }
  return { root, dir, env: cleanEnv({ GIT_DIR: dir, GIT_WORK_TREE: root, GIT_INDEX_FILE: path.join(dir, `index-${process.pid}`) }), repoGit: top ? git(cwd, ["rev-parse", "--absolute-git-dir"])?.trim() : undefined };
}

// Returns a tree id, or undefined when the folder can't be photographed (then callers fall back to plain git).
export function takeSnapshot(cwd: string): string | undefined {
  let index = "";
  try {
    const s = open(cwd);
    if (!s) return undefined;
    index = s.env.GIT_INDEX_FILE!; // per process: a turn's photo and a switch's photo can overlap
    fs.mkdirSync(path.join(s.dir, "info"), { recursive: true });
    fs.mkdirSync(path.join(s.dir, "objects", "info"), { recursive: true });
    let own = "";
    fs.rmSync(index, { force: true });
    if (s.repoGit) {
      const common = path.resolve(cwd, git(cwd, ["rev-parse", "--git-common-dir"])?.trim() || s.repoGit);
      fs.writeFileSync(path.join(s.dir, "objects", "info", "alternates"), path.join(common, "objects") + "\n"); // reuse stored files, don't copy them
      try { own = fs.readFileSync(path.join(common, "info", "exclude"), "utf8"); } catch {}
      try { fs.copyFileSync(path.join(s.repoGit, "index"), index); } catch {} // keeps git's "unchanged" cache: fast
    }
    const exclude = path.join(s.dir, "info", "exclude");
    const rules = [own, ...(s.repoGit ? [] : HEAVY), ...SECRET_FILES].join("\n") + "\n";
    fs.writeFileSync(exclude, rules);
    const untracked = git(s.root, ["ls-files", "-z", "--others", "--exclude-standard"], s.env)?.split("\0").filter(Boolean);
    if (!untracked || untracked.length > MAX_UNTRACKED) return undefined;
    const big = untracked.filter((f) => { try { return fs.lstatSync(path.join(s.root, f)).size > BIG_FILE; } catch { return false; } });
    if (big.length) fs.writeFileSync(exclude, rules + big.map((f) => "/" + f.replace(/[\\*?[\]!# ]/g, "\\$&")).join("\n") + "\n");
    if (git(s.root, ["add", "-A", "--ignore-errors", "."], s.env) === undefined) return undefined;
    return git(s.root, ["write-tree"], s.env)?.trim() || undefined;
  } catch (e) {
    logError("snapshot", e);
  } finally {
    if (index) fs.rmSync(index, { force: true });
  }
}

// Submodules with uncommitted work: a snapshot of the outer repo can't say when that work was done.
export function dirtySubmodules(cwd: string): string[] {
  return (git(cwd, ["status", "--porcelain=v2", "-z"]) ?? "").split("\0").flatMap((l) => { const m = l.match(/^1 \S+ S(?:.M.|..U) (?:\S+ ){5}(.+)$/); return m ? [m[1]] : []; });
}

export function changesBetween(cwd: string, before: string, after: string): Changes | undefined {
  try {
    const s = open(cwd);
    if (!s) return undefined;
    const base = ["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
    const names = git(s.root, [...base, "--name-status", "-z", before, after], s.env);
    if (names === undefined) return undefined;
    const parts = names.split("\0").filter(Boolean);
    const files: Change[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i], file: parts[i + 1] });
    const stat = git(s.root, [...base, "--stat", before, after, ...NO_SECRETS], s.env) ?? "";
    let diff = redact(git(s.root, [...base, before, after, ...NO_SECRETS], s.env) ?? ""); // before the cut: half a key no longer looks like one
    if (diff.length > MAX_DIFF) diff = diff.slice(0, MAX_DIFF) + "\n[diff truncated]";
    return { files, stat: stat.trimEnd(), diff };
  } catch (e) {
    logError("snapshot", e);
  }
}
