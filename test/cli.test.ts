import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const CLI = path.resolve(import.meta.dirname, "..", "src", "cli.ts");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tj-cli-"));
// Hermetic: PATH holds only guard stubs for claude/codex, so a test can never start the real ones.
const guard = tmp();
for (const n of ["claude", "codex"]) fs.writeFileSync(path.join(guard, n), '#!/bin/sh\necho "HERMETIC VIOLATION" >&2\nexit 97\n', { mode: 0o755 });
const SAFE = "/usr/bin:/bin";
const run = (args: string[], env: Record<string, string> = {}, cwd?: string) => {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8", cwd,
    env: { ...process.env, PATH: `${guard}:${SAFE}`, TWINJET_HOME: tmp(), TWINJET_CLAUDE_HOME: tmp(), TWINJET_CODEX_HOME: tmp(), ...env },
  });
  if (!env.ALLOW_GUARD_HIT) assert.doesNotMatch(r.stderr, /HERMETIC VIOLATION/);
  return r;
};

test("--help lists every command", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0);
  for (const c of ["status", "handoff --preview", "switch", "install", "config share", "config threshold", "config never-handoff", "doctor", "twinjet claude"]) assert.match(r.stdout, new RegExp(c));
});

test("config threshold validates and saves", () => {
  const home = tmp();
  const bad = run(["config", "threshold", "101"], { TWINJET_HOME: home });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /90 and 99/);
  assert.equal(run(["config", "threshold", "97"], { TWINJET_HOME: home }).status, 0);
  assert.match(run(["status"], { TWINJET_HOME: home }).stdout, /Asks at: 97%/);
});

test("status with no runs", () => {
  const r = run(["status"]);
  assert.match(r.stdout, /No Claude sessions recorded yet\./);
  assert.match(r.stdout, /Codex: unknown/);
  assert.match(r.stdout, /Asks at: 95%/);
});

test("status lists recent runs, skips old ones, omits missing windows", () => {
  const home = tmp();
  const runs = path.join(home, "runs");
  fs.mkdirSync(runs, { recursive: true });
  const w = (id: string, o: object) => fs.writeFileSync(path.join(runs, id + ".json"), JSON.stringify({ sessionId: id, transcriptPath: "/x", ...o }));
  w("a", { cwd: "/p/alpha", updatedAt: Date.now(), fiveHour: { pct: 42, resetsAt: Date.now() / 1000 + 3600 }, sevenDay: { pct: 10, resetsAt: 1 } });
  w("b", { cwd: "/p/beta", updatedAt: Date.now() - 1000, sevenDay: { pct: 7, resetsAt: 1 } });
  w("c", { cwd: "/p/old", updatedAt: Date.now() - 48 * 3600e3 });
  const out = run(["status"], { TWINJET_HOME: home }).stdout;
  assert.match(out, /alpha {2}Claude 5-hour 42% \(resets \d{1,2}:\d{2} [AP]M(, \w+)?\) {2}weekly 10%/);
  assert.match(out, /beta {2}weekly 7%/);
  assert.doesNotMatch(out, /beta.*5-hour/);
  assert.doesNotMatch(out, /^old/m);
});

test("doctor reports checks and fails when claude is missing", () => {
  const bin = tmp();
  for (const n of ["codex", "git"]) {
    fs.writeFileSync(path.join(bin, n), "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
  }
  const r = run(["doctor"], { PATH: `${bin}:${SAFE}` });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^fail .*claude/m);
  assert.match(r.stdout, /^ok .*codex 1\.0\.0/m);
  assert.match(r.stdout, /^warn .*twinjet install/m);
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\necho 2.0.0\n", { mode: 0o755 });
  assert.equal(run(["doctor"], { PATH: `${bin}:${SAFE}` }).status, 0);
});

test("handoff --preview without a run builds from git only and prints HANDOFF.md", () => {
  const cwd = tmp();
  const r = run(["handoff", "--preview"], {}, cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /No Claude Code session was found for this folder/);
  assert.match(r.stdout, /## 0\. Before you edit anything/);
});

test("config threshold abc exits 1", () => {
  assert.equal(run(["config", "threshold", "abc"]).status, 1);
});

test("twinjet claude and codex start the real CLI; an unknown command does not", () => {
  assert.equal(run(["claude", "--version"], { ALLOW_GUARD_HIT: "1" }).status, 97);
  assert.equal(run(["codex", "exec", "x"], { ALLOW_GUARD_HIT: "1" }).status, 97);
  assert.equal(run(["codexx"]).status, 1);
});

test("config never-handoff toggles this folder", () => {
  const home = tmp();
  const cwd = fs.realpathSync(tmp());
  const on = run(["config", "never-handoff"], { TWINJET_HOME: home }, cwd);
  assert.equal(on.status, 0);
  assert.equal(on.stdout, `Never hand off from ${cwd}: on\n`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).neverHandoff, [cwd]);
  assert.equal(run(["config", "never-handoff"], { TWINJET_HOME: home }, cwd).stdout, `Never hand off from ${cwd}: off\n`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).neverHandoff, []);
});
