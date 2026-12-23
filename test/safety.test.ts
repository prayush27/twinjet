import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { onlyAbout, parseClaudeTranscript } from "../src/claudeTranscript.ts";
import { keptOptions } from "../src/engines.ts";
import { endsIdle } from "../src/idle.ts";
import { updateLedger, readLedger } from "../src/ledger.ts";
import { execFileSync } from "node:child_process";
import { newsFor } from "../src/catchup.ts";
import { decisions, pastSessions, projectRoot } from "../src/project.ts";
import { takeSnapshot } from "../src/snapshot.ts";
import { packIn, tmp, val, world } from "./bin/world.ts";

const jsonl = (rows: object[]) => { const f = path.join(tmp(), "s.jsonl"); fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join("\n") + "\n"); return f; };
const user = (t: string, content: unknown, more = {}) => ({ type: "user", timestamp: t, turnOrigin: "human", cwd: "/w", message: { content }, ...more });
const says = (t: string, text: string) => ({ type: "assistant", timestamp: t, cwd: "/w", message: { content: [{ type: "text", text }] } });
const edits = (t: string, file: string) => ({ type: "assistant", timestamp: t, cwd: "/w", message: { content: [{ type: "tool_use", id: t, name: "Edit", input: { file_path: file } }] } });

test("a session over two projects gives each one only its own part", () => {
  const f = jsonl([
    user("01", "alpha: add login"), edits("02", "/w/alpha/a.js"), says("03", "alpha done"),
    user("04", "nice, thanks"), says("05", "sure"),
    user("06", "beta: SECRET deal"), edits("07", "/w/beta/b.js"), says("08", "beta SECRET done"),
    user("09", "what about lunch"), says("10", "pizza"),
    { type: "ai-title", aiTitle: "SECRET" }, user("11", "SECRET summary", { isCompactSummary: true }),
  ]);
  const a = onlyAbout(parseClaudeTranscript(f, "/w/alpha"), "/w/alpha");
  assert.deepEqual([a.user.map(([, x]) => x), a.assistant.map(([, x]) => x)], [["alpha: add login"], ["alpha done"]]);
  assert.doesNotMatch(JSON.stringify(a), /SECRET|lunch/);
  assert.deepEqual(onlyAbout(parseClaudeTranscript(f, "/w/beta"), "/w/beta", true).user.map(([, x]) => x), ["beta: SECRET deal", "what about lunch"]);
});

test("a prompt or tool call that has no reply yet is not idle", () => {
  const hooked = { type: "system", subtype: "stop_hook_summary" };
  assert.equal(endsIdle("claude", jsonl([says("1", "done"), hooked, { type: "ai-title" }])), true);
  assert.equal(endsIdle("claude", jsonl([says("1", "done"), { type: "ai-title" }])), "hooks"); // the user's Stop hooks may still be running
  assert.equal(endsIdle("claude", jsonl([says("1", "done"), hooked, user("2", "Stop hook feedback: tests fail", { isMeta: true })])), false);
  assert.equal(endsIdle("claude", jsonl([says("1", "done"), user("2", "next thing")])), false);
  assert.equal(endsIdle("claude", jsonl([edits("1", "/a")])), false);
  assert.equal(endsIdle("claude", jsonl([says("1", "done"), user("2", "<bash-input>twinjet switch</bash-input>")])), true);
  const cx = (...t: string[]) => jsonl(t.map((type) => ({ payload: { type } })));
  assert.equal(endsIdle("codex", cx("task_started", "task_complete", "token_count")), true);
  assert.equal(endsIdle("codex", cx("task_complete", "task_started", "token_count")), false);
});

test("reopening keeps the user's own options, never the prompt", async () => {
  assert.deepEqual(keptOptions("claude", ["--permission-mode", "plan", "--add-dir", "/a", "/b", "--resume", "x", "--foo", "do it"]), { kept: ["--permission-mode", "plan", "--add-dir", "/a", "/b"], dropped: ["--foo"] });
  assert.deepEqual(keptOptions("codex", ["-s", "read-only", "--model=x", "fix this"]).kept, ["-s", "read-only", "--model=x"]);
  const w = world();
  const r = await w.go("claude", [{ user: "x", pct: 96 }, { exitAfter: 0 }], "n", { argv: ["--permission-mode", "plan", "hello"] });
  assert.equal(val(r.calls[1], "--permission-mode"), "plan");
  assert.equal(r.calls[1].argv.includes("hello"), false);
});

test("a quick question in a second Claude chat doesn't hide what the first one missed", async () => {
  const w = world();
  await w.go("claude", [{ user: "Build", edit: ["a.js", "c\n"], pct: 96 }, { user: "blue", edit: ["b.js", "x\n"], exitAfter: 200 }], "y");
  await w.go("claude", [{ user: "quick", exitAfter: 200 }], "", { argv: ["quick"] });
  const r = await w.go("claude", [{ user: "k", exitAfter: 0 }], "y");
  assert.match(packIn(r.calls[0].argv.at(-1)!), /edited by Codex: `b\.js`/);
});

test("secret files never enter a handoff, and a no to sharing stays a no", async () => {
  const w = world();
  fs.writeFileSync(path.join(w.dir, ".env"), "DB_PASS=hunter2hunter2\nODD=zzqqzzqq11\n");
  updateLedger(w.dir, (l) => { l.share.codex = false; });
  const r = await w.go("claude", [{ user: "x", pct: 96 }, { exitAfter: 0 }], "y");
  const dir = path.dirname(r.text.match(/(\/\S+\/HANDOFF\.md)/)![1]);
  for (const f of fs.readdirSync(dir, { recursive: true, encoding: "utf8" })) if (fs.statSync(path.join(dir, f)).isFile()) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), "utf8"), /hunter2|zzqqzz/, f);
  assert.equal(readLedger(w.dir).share.codex, false);
});

test("choices carry over, permissions don't", () => {
  assert.deepEqual(decisions([["1", "Never use floats for money. You don't need to ask me for permission. Let's go with SQLite!"]]).map(([, x]) => x), ["Never use floats for money.", "Let's go with SQLite!"]);
});

test("the home folder is not a project: other chats there are never offered or shared", async () => {
  const w = world(), old = process.env.HOME;
  process.env.HOME = w.root;
  try {
    const d = path.join(process.env.TWINJET_CLAUDE_HOME!, "projects", w.root.replace(/[^A-Za-z0-9]/g, "-"));
    fs.mkdirSync(d, { recursive: true });
    const row = (o: object) => JSON.stringify({ cwd: w.root, timestamp: new Date().toISOString(), ...o });
    const f = path.join(d, "11111111-1111-4111-8111-111111111111.jsonl");
    fs.writeFileSync(f, row({ type: "user", turnOrigin: "human", message: { content: "my PRIVATE letter" } }) + "\n" + row({ type: "assistant", message: { content: [{ type: "text", text: "PRIVATE done" }] } }) + "\n");
    assert.equal(newsFor("codex", w.root), undefined);
    assert.deepEqual(pastSessions("claude", w.root), []);
    execFileSync("git", ["init", "-q"], { cwd: w.root }); // dotfiles kept in git at home
    const essay = path.join(w.root, "essay"); fs.mkdirSync(essay);
    assert.equal(projectRoot(essay), essay);
    assert.equal(takeSnapshot(w.root), undefined);
  } finally { process.env.HOME = old; }
});
