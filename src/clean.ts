import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { allLedgers } from "./ledger.ts";
import { paths } from "./paths.ts";
import { projectKey } from "./snapshot.ts";

const DAYS = 30;
// Handoffs hold code and chat text, so they don't stay forever. Only Twinjet's own folders are touched.
export function cleanUp(now = Date.now()): void {
  const keep = new Set(allLedgers().flatMap((l) => (l.home && now - l.home.at < DAYS * 86400_000 ? [path.resolve(l.home.dir)] : [])));
  for (const dir of [paths().handoffs, paths().runs, paths().snapshots]) {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      if (keep.has(p)) continue;
      const newest = Math.max(...[p, path.join(p, "info", "exclude")].map((f) => { try { return fs.lstatSync(f).mtimeMs; } catch { return 0; } }));
      if (now - newest > DAYS * 86400_000) fs.rmSync(p, { recursive: true, force: true });
    }
  }
  // A project in daily use keeps its snapshot folder, so old file contents inside it are dropped here, once a day.
  const trees = allLedgers().flatMap((l) => [l.home?.tree, l.seen.claude?.tree, l.seen.codex?.tree].filter((t) => !!t).map((t) => ({ root: l.root, t: t! })));
  for (const n of fs.readdirSync(paths().snapshots)) {
    const dir = path.join(paths().snapshots, n), mark = path.join(dir, "twinjet-pruned");
    try { if (now - fs.statSync(mark).mtimeMs < 86400_000) continue; } catch {}
    fs.writeFileSync(mark, "");
const git = (...a: string[]) => spawnSync("git", a, { env: { ...process.env, GIT_DIR: dir }, stdio: "ignore", timeout: 5000 }).status === 0;
    // git refuses to prune at all when one of the trees to keep is missing
    git("prune", `--expire=${DAYS}.days.ago`, ...trees.filter((x) => projectKey(x.root) === n && git("cat-file", "-e", x.t)).map((x) => x.t));
  }
}
