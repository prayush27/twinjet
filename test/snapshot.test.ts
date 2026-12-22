import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { changesBetween, takeSnapshot } from "../src/snapshot.ts";

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tj-snap-")));
process.env.TWINJET_HOME = tmp();
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" });
const put = (d: string, f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
function repo() {
  const d = tmp();
  git(d, "init", "-q");
  put(d, "a.txt", "one\n"); put(d, "b.txt", "b\n");
  git(d, "add", "."); git(d, "commit", "-qm", "init");
  return d;
}

test("only the away changes show, not edits that were already uncommitted", () => {
  const d = repo();
  put(d, "a.txt", "one\nclaude\n"); put(d, "claude new.txt", "x\n");
  const before = takeSnapshot(d)!;
  put(d, "b.txt", "b\ncodex\n"); put(d, "codex.txt", "y\n"); fs.rmSync(path.join(d, "claude new.txt"));
  const c = changesBetween(d, before, takeSnapshot(d)!)!;
  assert.deepEqual(c.files, [{ status: "M", file: "b.txt" }, { status: "D", file: "claude new.txt" }, { status: "A", file: "codex.txt" }]);
  assert.ok(c.diff.includes("+codex") && !c.diff.includes("+claude"));
});

test("a commit made while away still shows as a change", () => {
  const d = repo();
  const before = takeSnapshot(d)!;
  put(d, "a.txt", "two\n"); git(d, "commit", "-qam", "away");
  assert.deepEqual(changesBetween(d, before, takeSnapshot(d)!)!.files, [{ status: "M", file: "a.txt" }]);
});

test("the project's own git is untouched", () => {
  const d = repo();
  put(d, "a.txt", "staged\n"); git(d, "add", "a.txt"); put(d, "a.txt", "unstaged\n"); put(d, "n.txt", "n\n");
  const state = () => [git(d, "status", "--porcelain"), git(d, "count-objects", "-v"), git(d, "diff", "--cached")].join("|");
  const s = state();
  takeSnapshot(d);
  assert.equal(state(), s);
});

test("secret, ignored and big untracked files are left out", () => {
  const d = repo();
  put(d, ".gitignore", "ignored.txt\n");
  const before = takeSnapshot(d)!;
  put(d, ".env", "API_KEY=abcdefgh\n"); put(d, "ignored.txt", "x"); put(d, "big file.bin", "x".repeat(6 * 1024 * 1024)); put(d, "ok.txt", "x");
  assert.deepEqual(changesBetween(d, before, takeSnapshot(d)!)!.files.map((f) => f.file), ["ok.txt"]);
});

test("works from a subfolder, a repo with no commits, and a folder without git", () => {
  const d = repo(); put(d, "sub/x.txt", "1");
  assert.equal(takeSnapshot(path.join(d, "sub")), takeSnapshot(d));
  const e = tmp(); git(e, "init", "-q"); put(e, "x", "1");
  assert.ok(takeSnapshot(e));
  const p = tmp(); put(p, "x.txt", "1"); put(p, "node_modules/y.js", "1");
  const before = takeSnapshot(p)!; put(p, "x.txt", "2"); put(p, "node_modules/y.js", "2");
  assert.deepEqual(changesBetween(p, before, takeSnapshot(p)!)!.files, [{ status: "M", file: "x.txt" }]);
  assert.equal(fs.existsSync(path.join(p, ".git")), false);
});

test("works in a linked worktree", () => {
  const d = repo(), w = path.join(tmp(), "wt");
  git(d, "worktree", "add", "-q", w);
  const before = takeSnapshot(w)!; put(w, "a.txt", "wt\n");
  assert.deepEqual(changesBetween(w, before, takeSnapshot(w)!)!.files, [{ status: "M", file: "a.txt" }]);
});
