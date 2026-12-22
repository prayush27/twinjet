import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Reads env on every call so tests can point it at a temp dir.
export function paths() {
  const home = process.env.TWINJET_HOME || path.join(os.homedir(), ".twinjet");
  return {
    home,
    runs: path.join(home, "runs"),
    handoffs: path.join(home, "handoffs"),
    pending: path.join(home, "pending"),
    snapshots: path.join(home, "snapshots"),
    projects: path.join(home, "projects"),
    config: path.join(home, "config.json"),
    errors: path.join(home, "errors.log"),
    claudeHome: process.env.TWINJET_CLAUDE_HOME || path.join(os.homedir(), ".claude"),
    codexHome: process.env.TWINJET_CODEX_HOME || path.join(os.homedir(), ".codex"),
  };
}

// Packs hold code and transcripts: only the user may read them.
export function ensureDirs(): void {
  const p = paths();
  for (const d of [p.home, p.runs, p.handoffs, p.pending, p.snapshots, p.projects]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  try { if (fs.statSync(p.home).mode & 0o077) fs.chmodSync(p.home, 0o700); } catch {} // not ours (e.g. after sudo): leave it
}
