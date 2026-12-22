import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sh, gitInfo, detectTestCommand, runTests, findMarkers, projectFacts } from "./../src/evidence.ts";
import { rulesFor as readRules } from "../src/project.ts";
process.env.TWINJET_CLAUDE_HOME = process.env.TWINJET_CODEX_HOME = "/nonexistent";

process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
const tmp = () => mkdtempSync(join(tmpdir(), "tj-ev-"));
const git = (cwd: string, ...a: string[]) => sh(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], cwd);
function repo() {
  const d = tmp();
  git(d, "init", "-q");
  writeFileSync(join(d, "a.txt"), "one\n");
  git(d, "add", ".");
  git(d, "commit", "-qm", "init");
  return d;
}

test("sh merges output and reports timeout", () => {
  const r = sh("echo hi; echo err >&2", tmp());
  assert.equal(r.code, 0);
  assert.match(r.out, /hi/);
  assert.match(r.out, /err/);
  assert.equal(sh("sleep 5", tmp(), 300).timedOut, true);
});

test("non-repo", () => {
  assert.deepEqual(gitInfo(tmp()), { isRepo: false });
});

test("repo: stat, untracked, ignored excluded, session commits", () => {
  const d = repo();
  writeFileSync(join(d, ".gitignore"), "ign.txt\n");
  git(d, "add", ".gitignore");
  git(d, "commit", "-qm", "ignore");
  writeFileSync(join(d, "a.txt"), "one\ntwo\n");
  writeFileSync(join(d, "new.txt"), "x\n");
  writeFileSync(join(d, "ign.txt"), "x\n");
  const g = gitInfo(d, "2000-01-01T00:00:00Z");
  assert.ok(g.isRepo);
  if (!g.isRepo) return;
  assert.match(g.stat, /a\.txt/);
  assert.deepEqual(g.untracked, ["new.txt"]);
  assert.equal(g.sessionCommits.length, 2);
  assert.deepEqual(gitInfo(d).isRepo && (gitInfo(d) as any).sessionCommits, []);
});

test("detectTestCommand", () => {
  const w = (files: Record<string, string>) => {
    const d = tmp();
    for (const [k, v] of Object.entries(files)) writeFileSync(join(d, k), v);
    return detectTestCommand(d);
  };
  assert.equal(w({ "package.json": '{"scripts":{"test":"jest"}}' }), "npm test --silent");
  assert.equal(w({ "package.json": '{"scripts":{"test":"jest"}}', "pnpm-lock.yaml": "" }), "pnpm test");
  assert.equal(w({ "package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }), undefined);
  assert.equal(w({ "Cargo.toml": "" }), "cargo test");
  assert.equal(w({ "go.mod": "" }), "go test ./...");
  assert.equal(w({ "pytest.ini": "" }), "python3 -m pytest -q");
  assert.equal(w({ "package.json": "{}", "pytest.ini": "" }), undefined); // package.json wins: not pytest
  assert.equal(w({ Makefile: "test:\n\ttrue\n" }), "make test");
  assert.equal(w({}), undefined);
});

test("runTests: skipped, none, real exit code, timeout kills grandchildren", async () => {
  const d = tmp();
  assert.deepEqual(await runTests(d, true), {});
  writeFileSync(join(d, "Makefile"), "test:\n\texit 3\n");
  assert.deepEqual(await runTests(d, false), { cmd: "make test", skipped: true });
  const r = await runTests(d, true);
  assert.equal(r.code, 2); // make reports 2 when a recipe fails
  writeFileSync(join(d, "Makefile"), "test:\n\ttrue\n");
  assert.equal((await runTests(d, true)).code, 0);
  writeFileSync(join(d, "Makefile"), "test:\n\tsh -c 'sleep 30 & sleep 30'\n");
  const t0 = Date.now();
  const to = await runTests(d, true, 500);
  assert.equal(to.timedOut, true);
  assert.ok(Date.now() - t0 < 3000);
});

test("findMarkers: added lines and untracked only", () => {
  const d = repo();
  writeFileSync(join(d, "a.txt"), "one // TODO old\n");
  git(d, "commit", "-qam", "todo");
  writeFileSync(join(d, "a.txt"), "one // TODO old\nnew // FIXME added\n");
  writeFileSync(join(d, "u.txt"), "x\nHACK here\n");
  writeFileSync(join(d, "bin.dat"), Buffer.from([0, 1, 2, 84, 79, 68, 79]));
  const g = gitInfo(d);
  const m = findMarkers(d, g);
  assert.deepEqual(m, [["a.txt", "new // FIXME added"], ["u.txt", "HACK here"]]);
});

test("readRules and projectFacts redact", () => {
  const d = repo();
  writeFileSync(join(d, "AGENTS.md"), "key sk-ant-abcdefghijklmnopqrstuvwxyz0123\n");
  const r = readRules(d, d);
  assert.equal(r.length, 1);
  assert.equal(r[0][0], "AGENTS.md");
  assert.doesNotMatch(r[0][1], /sk-ant-abc/);
  writeFileSync(join(d, "package.json"), '{"name":"x","scripts":{"test":"jest"},"dependencies":{"a":"1"}}');
  const f = projectFacts(d).join("\n");
  assert.match(f, /package\.json\*\* name: `x`/);
  assert.match(f, /Tracked files/);
  mkdirSync(join(d, ".claude"));
  writeFileSync(join(d, ".claude/CLAUDE.md"), "hi");
  assert.equal(readRules(d, d).length, 2);
});

test("repo with no commits: no git errors leak", () => {
  const d = tmp();
  git(d, "init", "-q");
  writeFileSync(join(d, "n.txt"), "x\n");
  const g = gitInfo(d, "2000-01-01T00:00:00Z");
  assert.ok(g.isRepo);
  if (!g.isRepo) return;
  assert.equal(g.diff, "");
  writeFileSync(join(d, "s.txt"), "staged\n");
  git(d, "add", "s.txt");
  const s = gitInfo(d);
  assert.ok(s.isRepo && s.diff.includes("+staged") && s.stat.includes("s.txt"));
  assert.deepEqual(g.sessionCommits, []);
  assert.deepEqual(g.untracked, ["n.txt"]);
  assert.doesNotMatch(JSON.stringify(g), /fatal/);
});

test("findMarkers survives user diff config", () => {
  const d = repo();
  writeFileSync(join(d, "a.txt"), "one\nTODO x\n");
  Object.assign(process.env, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "diff.mnemonicPrefix", GIT_CONFIG_VALUE_0: "true", GIT_CONFIG_KEY_1: "color.ui", GIT_CONFIG_VALUE_1: "always" });
  try {
    assert.deepEqual(findMarkers(d, gitInfo(d)), [["a.txt", "TODO x"]]);
  } finally {
    for (const k of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_CONFIG_KEY_1", "GIT_CONFIG_VALUE_1"]) delete process.env[k];
  }
});

test("readRules tolerates a directory named AGENTS.md", () => {
  const d = tmp();
  mkdirSync(join(d, "AGENTS.md"));
  assert.deepEqual(readRules(d), []);
});
