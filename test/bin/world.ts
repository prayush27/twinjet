import { before, afterEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { runEngine } from "../../src/session.ts";
import { real } from "../../src/util.ts";
import { execFileSync, spawnSync } from "node:child_process";

export const BIN = path.resolve(import.meta.dirname);
// Hermetic PATH: fake claude/codex first, node symlinked in (they use env node), never the real claude/codex dirs.
export const NODE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tj-node-"));
fs.symlinkSync(process.execPath, path.join(NODE_DIR, "node"));
before(() => { for (const n of ["claude", "codex"]) fs.accessSync(path.join(BIN, n), fs.constants.X_OK); });


export const sink = () => {
  let text = "";
  return { out: new Writable({ write(c, _e, cb) { text += c; cb(); } }), text: () => text };
};

// ------------------------------------------------------------ full trips with fake CLIs
const START = process.cwd();
export const tmp = () => real(fs.mkdtempSync(path.join(os.tmpdir(), "tj-e2e-")));
afterEach(() => { process.chdir(START); for (const k of ["TWINJET_HOME", "TWINJET_CLAUDE_HOME", "TWINJET_CODEX_HOME"]) delete process.env[k]; });

export function world() {
  const root = tmp(), dir = path.join(root, "shop");
  fs.mkdirSync(dir);
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  fs.writeFileSync(path.join(dir, "a.js"), "1\n"); fs.writeFileSync(path.join(dir, "b.js"), "1\n");
  git("init", "-q"); git("add", "."); git("commit", "-qm", "init");
  const homes = { TWINJET_HOME: path.join(root, "tj"), TWINJET_CLAUDE_HOME: path.join(root, "claude"), TWINJET_CODEX_HOME: path.join(root, "codex") };
  for (const h of Object.values(homes)) fs.mkdirSync(h);
  Object.assign(process.env, homes);
  process.chdir(dir);
  const log = path.join(root, "log");
  const go = async (first: "claude" | "codex", plan: object[], answers = "", o: { argv?: string[]; start?: "switch"; path?: string } = {}) => {
    fs.writeFileSync(log, "");
    const s = sink(), input = new PassThrough();
    // one answer per question: type only when asked, like a person
    const left = answers.split("");
    const out = new Writable({ write(c, e, cb) { s.out.write(c, e); if (/\[(y\/n|1\/2)\]/.test(String(c))) { const a = left.shift(); if (a) input.write(a + "\n"); else input.end(); } cb(); } });
    const code = await runEngine(first, o.argv ?? [], { input, output: out, pollMs: 50, settleMs: 100, env: { PATH: o.path ?? `${BIN}:${NODE_DIR}:/usr/bin:/bin`, HOME: root, ...homes, FAKE_LOG: log, FAKE_PLAN: JSON.stringify(plan) } }, o.start);
    // The logbook entry is written by a detached process: let it finish, or it lands in the middle of the next step.
    for (const f of fs.existsSync(path.join(homes.TWINJET_HOME, "runs")) ? fs.readdirSync(path.join(homes.TWINJET_HOME, "runs")) : []) {
      const id = f.match(/^launch-(.{36})\.json$/)?.[1];
      while (id && spawnSync("pgrep", ["-f", `seen ${id}`]).status === 0) await new Promise((r) => setTimeout(r, 50));
    }
    const calls: { cmd: string; argv: string[]; cwd: string; context?: string }[] = fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return { code, text: s.text(), calls, left: left.join("") };
  };
  return { root, dir, git, go };
}
export const val = (c: { argv: string[] }, f: string) => c.argv[c.argv.indexOf(f) + 1];
export const packIn = (text: string) => fs.readFileSync(text.match(/(\/\S+\/HANDOFF\.md)/)![1], "utf8");

