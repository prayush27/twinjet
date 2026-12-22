import fs from "node:fs";
import path from "node:path";
import { allLedgers } from "./ledger.ts";
import { paths } from "./paths.ts";

const DAYS = 30;
// Handoffs hold code and chat text, so they don't stay forever. Only Twinjet's own folders are touched.
export function cleanUp(now = Date.now()): void {
  const keep = new Set(allLedgers().flatMap((l) => (l.home ? [path.resolve(l.home.dir)] : [])));
  for (const dir of [paths().handoffs, paths().runs, paths().snapshots]) {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      if (keep.has(p)) continue;
      const newest = Math.max(...[p, path.join(p, "info", "exclude")].map((f) => { try { return fs.lstatSync(f).mtimeMs; } catch { return 0; } }));
      if (now - newest > DAYS * 86400_000) fs.rmSync(p, { recursive: true, force: true });
    }
  }
}
