// One test per defect found by the last review before going public.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { newsFor } from "../src/catchup.ts";
import { cleanUp } from "../src/clean.ts";
import { toggleNeverHandoff } from "../src/config.ts";
import { claudeSlug, memoryNotes } from "../src/project.ts";
import { updateLedger } from "../src/ledger.ts";
import { takeSnapshot } from "../src/snapshot.ts";
import { packIn, val, world } from "./bin/world.ts";

const init = (d: string) => { fs.mkdirSync(d, { recursive: true }); execFileSync("git", ["init", "-q"], { cwd: d }); };
const whole = (text: string) => { const d = path.dirname(text.match(/(\/\S+\/HANDOFF\.md)/)![1]); return fs.readdirSync(d, { recursive: true, encoding: "utf8" }).map((f) => path.join(d, f)).filter((f) => fs.statSync(f).isFile()).map((f) => fs.readFileSync(f, "utf8")).join("\n"); };
async function atHome<T>(w: ReturnType<typeof world>, f: () => Promise<T>): Promise<T> { const old = process.env.HOME; process.env.HOME = w.root; try { return await f(); } finally { process.env.HOME = old; } }

test("dotfiles kept in git at home never enter a handoff", async () => {
  const w = world();
  await atHome(w, async () => {
    init(w.root); fs.writeFileSync(path.join(w.root, "diary.txt"), "PRIVATE diary\n");
    const essay = path.join(w.root, "essay"); fs.mkdirSync(essay);
    for (const dir of [essay, w.root]) { process.chdir(dir); const r = await w.go("claude", [{ user: "write", pct: 96 }, { exitAfter: 0 }], "y"); assert.doesNotMatch(whole(r.text), /PRIVATE|diary/); }
  });
});

test("the prompt can't be swallowed by the user's own list options", async () => {
  const w = world(), argv = ["--mcp-config", "mcp.json"];
  const r = await w.go("claude", [{ user: "Build", pct: 96 }, { pct: 97 }, { exitAfter: 0 }], "yy", { argv });
  const a = r.calls[2].argv;
  assert.deepEqual(a.slice(0, 3), ["--mcp-config", "mcp.json", "--settings"]);
  assert.ok(a.at(-3) === "--resume" && a.at(-1)!.startsWith("[Twinjet]"));
});

test("a TODO inside .env stays out", async () => {
  const w = world(); fs.writeFileSync(path.join(w.dir, ".env"), "ODDNAME=zzqqzzqq11 # TODO rotate\n");
  assert.doesNotMatch(whole((await w.go("claude", [{ user: "x", pct: 96 }, { exitAfter: 0 }], "y")).text), /zzqqzzqq11/);
});

test("after a return, the next switch follows the work, not the first project", async () => {
  const w = world(), blog = path.join(w.root, "blog"); init(blog);
  await atHome(w, async () => {
    process.chdir(w.root);
    const r = await w.go("claude", [{ user: "shop", edit: ["shop/a.js", "1"], pct: 96 }, { pct: 97 }, { user: "blog", edit: ["blog/p.md", "1"], pct: 98, resetIn: 9000 }, { exitAfter: 0 }], "yyn");
    assert.match(r.text, /your work on shop with OpenAI[\s\S]*your work on blog with OpenAI/);
  });
});

test("turned off for a plain folder: also when Claude was started above it", async () => {
  const w = world(), client = path.join(w.root, "client"); fs.mkdirSync(client);
  await atHome(w, async () => {
    toggleNeverHandoff(client); process.chdir(w.root);
    const r = await w.go("claude", [{ user: "x", edit: ["client/x.md", "1"], pct: 96, exitAfter: 2500 }], "y");
    assert.doesNotMatch(r.text, /\[y\/n\]/);
  });
});

test("uncommitted work in a submodule is named, not called 'no files changed'", async () => {
  const w = world(), lib = path.join(w.root, "libsrc"); init(lib); fs.writeFileSync(path.join(lib, "l.js"), "1\n");
  const g = (d: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...a], { cwd: d, stdio: "pipe" });
  g(lib, "add", "."); g(lib, "commit", "-qm", "l"); g(w.dir, "submodule", "add", "-q", lib, "lib"); g(w.dir, "commit", "-qm", "sub");
  await w.go("claude", [{ user: "Build", pct: 96 }, { user: "k", edit: ["lib/l.js", "2\n"], exitAfter: 300 }], "y");
  const md = packIn((await w.go("claude", [{ exitAfter: 0 }], "y")).calls[0].argv.at(-1)!);
  assert.match(md, /submodules have uncommitted changes.*`lib`/);
});

test("switching a conversation that began without Twinjet still remembers the way back", async () => {
  const w = world(), id = "11111111-1111-4111-8111-111111111111", d = path.join(process.env.TWINJET_CLAUDE_HOME!, "projects", claudeSlug(w.dir));
  fs.mkdirSync(d, { recursive: true });
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(d, id + ".jsonl"), [{ type: "user", turnOrigin: "human", timestamp: at, cwd: w.dir, message: { content: "old work" } }, { type: "assistant", timestamp: at, cwd: w.dir, message: { content: [{ type: "text", text: "ok" }] } }].map((x) => JSON.stringify(x)).join("\n") + "\n");
  await w.go("codex", [{ user: "go on", edit: ["b.js", "2\n"], exitAfter: 300 }], "y", { start: "switch" });
  const r = await w.go("claude", [{ exitAfter: 0 }], "y");
  assert.equal(val(r.calls[0], "--resume"), id);
  assert.match(packIn(r.calls[0].argv.at(-1)!), /edited by Codex: `b\.js`/);
});

test("an unfinished return doesn't keep a handoff forever", () => {
  const w = world(), old = Date.now() - 60 * 86400_000, dir = path.join(process.env.TWINJET_HOME!, "handoffs", "x");
  updateLedger(w.dir, (l) => { l.home = { engine: "claude", sessionId: "s", launchCwd: w.dir, dir, at: old }; });
  fs.mkdirSync(dir, { recursive: true }); fs.utimesSync(dir, old / 1000, old / 1000);
  cleanUp();
  assert.equal(fs.existsSync(dir), false);
});

test("Codex used by hand in a subfolder of the repo is noticed", () => {
  const w = world(), api = path.join(w.dir, "api"), d = path.join(process.env.TWINJET_CODEX_HOME!, "sessions"); fs.mkdirSync(api); fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, "rollout-1-22222222-2222-4222-8222-222222222222.jsonl"), [{ type: "session_meta", payload: { cwd: api } }, { type: "response_item", timestamp: new Date().toISOString(), payload: { type: "message", role: "user", content: [{ text: "hi" }] } }].map((x) => JSON.stringify(x)).join("\n"));
  assert.equal(newsFor("claude", w.dir)?.kind, "first");
});

test("two folders that share one notes folder don't share notes", () => {
  const w = world(), a = path.join(w.root, "my-app"), b = path.join(w.root, "my_app"); fs.mkdirSync(a); fs.mkdirSync(b);
  const d = path.join(process.env.TWINJET_CLAUDE_HOME!, "projects", claudeSlug(a)); fs.mkdirSync(path.join(d, "memory"), { recursive: true });
  fs.writeFileSync(path.join(d, "memory", "n.md"), "note about my-app"); fs.writeFileSync(path.join(d, "s.jsonl"), JSON.stringify({ type: "user", cwd: a }) + "\n");
  assert.equal(memoryNotes(a).length, 1);
  assert.equal(memoryNotes(b).length, 0);
});

test("old snapshot contents are dropped, the ones still needed stay", () => {
  const w = world(), age = (d: string) => { for (const f of fs.readdirSync(d, { recursive: true, encoding: "utf8" })) if (/^..\/.{38}$/.test(f)) fs.utimesSync(path.join(d, f), 1, 1); };
  fs.writeFileSync(path.join(w.dir, "n.txt"), "one\n"); const old = takeSnapshot(w.dir)!;
  fs.writeFileSync(path.join(w.dir, "n.txt"), "two\n"); const kept = takeSnapshot(w.dir)!;
  const snap = path.join(process.env.TWINJET_HOME!, "snapshots"), dir = path.join(snap, fs.readdirSync(snap)[0]);
  age(path.join(dir, "objects"));
  updateLedger(w.dir, (l) => { l.seen.claude = { sessionId: "s", at: 1, launchCwd: w.dir, tree: kept }; l.seen.codex = { sessionId: "s", at: 1, launchCwd: w.dir, tree: "0".repeat(39) + "1" }; });
  cleanUp();
  const has = (t: string) => spawnSync("git", ["cat-file", "-e", `${t}:n.txt`], { env: { ...process.env, GIT_DIR: dir } }).status === 0;
  assert.deepEqual([has(old), has(kept)], [false, true]);
});
