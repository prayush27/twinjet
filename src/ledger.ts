// One small logbook per project: what each engine last saw here, so either one can be told exactly what it missed.
import fs from "node:fs";
import path from "node:path";
import type { Engine } from "./engines.ts";
import { ensureDirs, paths } from "./paths.ts";
import { projectKey } from "./snapshot.ts";
import { real } from "./util.ts";

export type Seen = { sessionId: string; at: number; tree?: string; launchCwd: string };
export type Home = { engine: Engine; sessionId: string; launchCwd: string; resetsAt?: number; dir: string; at: number; tree?: string };
export type Ledger = {
  root: string;
  seen: Partial<Record<Engine, Seen>>;
  share: Partial<Record<Engine, boolean>>; // may this engine be told what the other one did here? unset: not asked yet
  briefed: Partial<Record<Engine, string>>; // the session that already read the project brief
  home?: Home; // the conversation to go back to
};

const fileFor = (root: string) => path.join(paths().projects, `${projectKey(root)}.json`);
export function readLedger(root: string): Ledger {
  let l: any;
  try { l = JSON.parse(fs.readFileSync(fileFor(root), "utf8")); } catch {}
  return { root: real(root), seen: l?.seen ?? {}, share: l?.share ?? {}, briefed: l?.briefed ?? {}, home: l?.home };
}
// One writer at a time: the hook's process and the one around the CLI both write here, and a lost note could be the way back.
function locked<T>(file: string, f: () => T): T {
  const lock = `${file}.lock`, until = Date.now() + 2000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, "wx")); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (Date.now() > until) break; // left behind by a process that was killed: writing takes a millisecond, not two seconds
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { return f(); } finally { fs.rmSync(lock, { force: true }); }
}
export function updateLedger(root: string, f: (l: Ledger) => void): Ledger {
  ensureDirs();
  return locked(fileFor(root), () => {
    const l = readLedger(root);
    f(l);
    const tmp = `${fileFor(root)}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(l, null, 2) + "\n");
    fs.renameSync(tmp, fileFor(root));
    return l;
  });
}
export function allLedgers(): Ledger[] {
  let names: string[] = [];
  try { names = fs.readdirSync(paths().projects).filter((n) => n.endsWith(".json")); } catch {}
  return names.flatMap((n) => { try { const l = JSON.parse(fs.readFileSync(path.join(paths().projects, n), "utf8")); return typeof l.root === "string" ? [readLedger(l.root)] : []; } catch { return []; } });
}
