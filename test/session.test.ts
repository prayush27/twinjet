import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { askYesNo } from "../src/ask.ts";
import { decideAfterClaude, runTwinjet } from "../src/session.ts";

const BIN = path.resolve(import.meta.dirname, "bin");
// Hermetic PATH: fake claude/codex first, node symlinked in (they use env node), never the real claude/codex dirs.
const NODE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tj-node-"));
fs.symlinkSync(process.execPath, path.join(NODE_DIR, "node"));
before(() => { for (const n of ["claude", "codex"]) fs.accessSync(path.join(BIN, n), fs.constants.X_OK); });
const FIXTURE = path.resolve(import.meta.dirname, "fixtures", "claude-session.jsonl");

// ------------------------------------------------------------ askYesNo
const sink = () => {
  let text = "";
  return { out: new Writable({ write(c, _e, cb) { text += c; cb(); } }), text: () => text };
};

test("askYesNo re-asks until y/yes/n/no", async () => {
  const s = sink();
  const input = new PassThrough();
  input.end("\n\nmaybe\nY\n");
  assert.equal(await askYesNo("Go? [y/n]", input, s.out), true);
  assert.equal(s.text().split("Go? [y/n]").length - 1, 4);
});

test("askYesNo: no is false, EOF is false", async () => {
  const a = new PassThrough();
  a.end("no\n");
  assert.equal(await askYesNo("Go? [y/n]", a, sink().out), false);
  const b = new PassThrough();
  b.end();
  assert.equal(await askYesNo("Go? [y/n]", b, sink().out), false);
});

// ------------------------------------------------------------ decideAfterClaude
const NOW = 1_800_000_000_000;
const run = (five?: number, seven?: number, resetsAt = NOW / 1000 + 600) => ({
  sessionId: "s", cwd: "/p", transcriptPath: "", updatedAt: 0,
  ...(five === undefined ? {} : { fiveHour: { pct: five, resetsAt } }),
  ...(seven === undefined ? {} : { sevenDay: { pct: seven, resetsAt: resetsAt + 1000 } }),
});

test("decideAfterClaude", () => {
  assert.deepEqual(decideAfterClaude(undefined, 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(), 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(94), 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(95), 95, NOW), { kind: "offer-codex", pct: 95, resetsAt: NOW / 1000 + 600, window: "5-hour" });
  assert.deepEqual(decideAfterClaude(run(99, undefined, NOW / 1000 - 1), 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(10, 96), 95, NOW), { kind: "offer-codex", pct: 96, resetsAt: NOW / 1000 + 1600, window: "weekly" });
});

// ------------------------------------------------------------ e2e with fake claude/codex
const ENV_KEYS = ["TWINJET_HOME", "TWINJET_CLAUDE_HOME", "TWINJET_CODEX_HOME"];
let saved: Record<string, string | undefined>;
let tmp: string, oldCwd: string, log: string;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "twinjet-session-")));
  process.env.TWINJET_HOME = path.join(tmp, "home");
  process.env.TWINJET_CLAUDE_HOME = path.join(tmp, "claude");
  process.env.TWINJET_CODEX_HOME = path.join(tmp, "codex");
  fs.mkdirSync(path.join(tmp, "proj"));
  oldCwd = process.cwd();
  process.chdir(path.join(tmp, "proj"));
  log = path.join(tmp, "log.jsonl");
});
afterEach(() => {
  process.chdir(oldCwd);
  for (const k of ENV_KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Answers each [y/n] question once it is printed, like a person at the keyboard.
function terminal(answers: string[]) {
  const input = new PassThrough();
  let text = "";
  const output = new Writable({
    write(c, _e, cb) {
      text += c;
      if (/\[y\/n\] $/.test(text)) {
        const a = answers.shift();
        a === undefined ? input.end() : input.write(a + "\n");
      }
      cb();
    },
  });
  return { input, output, text: () => text };
}

const env = (extra: Record<string, string>) => ({
  ...process.env, PATH: `${BIN}:${NODE_DIR}:/usr/bin:/bin`, FAKE_LOG: log, TWINJET_NO_NOTIFY: "1", ...extra,
});
const calls = () => fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { cmd: string; argv: string[] });

test("e2e: Claude near limit -> Codex -> back to the same Claude session", async () => {
  const transcript = path.join(tmp, "t.jsonl");
  fs.copyFileSync(FIXTURE, transcript);
  const t = terminal(["y", "y"]);
  const code = await runTwinjet([], {
    ...t, env: env({ FAKE_PCT: "96", FAKE_RESET_IN: "2", FAKE_CODEX_SLEEP: "2100", FAKE_TRANSCRIPT: transcript }),
  });
  const c = calls();
  assert.deepEqual(c.map((x) => x.cmd), ["claude", "codex", "claude"]);
  const sid = c[0].argv[c[0].argv.indexOf("--session-id") + 1];
  assert.match(sid, /^[0-9a-f-]{36}$/);
  assert.match(c[1].argv.at(-1)!, /HANDOFF\.md/);
  assert.equal(c[2].argv[0], "--resume");
  assert.equal(c[2].argv[1], sid);
  assert.match(t.text(), /Claude is at 96% of its 5-hour limit \(resets \d{1,2}:\d\d [AP]M\)\.\nCodex budget left: unknown\nSaying yes shares this repo with OpenAI \(Codex\)\.\nContinue in Codex\? \[y\/n\] /);
  assert.match(t.text(), /Claude's limit has reset\. Switch back to Claude\? \[y\/n\] /);
  assert.equal(code, 0);
  console.log("--- printed by runTwinjet ---\n" + t.text());
});

test("e2e: Codex that dies at once -> could not start, returns 1", async () => {
  const t = terminal(["y"]);
  const code = await runTwinjet([], { ...t, env: env({ FAKE_PCT: "96", FAKE_RESET_IN: "600", FAKE_CODEX_EXIT: "127" }) });
  assert.equal(code, 1);
  assert.match(t.text(), /Codex could not start\. Your handoff is at .+/);
});

test("e2e: Claude well under the limit -> no question, Claude's exit code", async () => {
  const t = terminal([]);
  const code = await runTwinjet(["hello"], { ...t, env: env({ FAKE_PCT: "50", FAKE_CLAUDE_EXIT: "3" }) });
  assert.equal(code, 3);
  assert.equal(t.text(), "");
  assert.equal(calls()[0].argv.at(-1), "hello");
});

test("e2e: resumes the previous Codex session; reset not reached yet", async () => {
  const back = path.join(process.env.TWINJET_HOME!, "handoffs", "proj-20261211-000000-back");
  fs.mkdirSync(back, { recursive: true });
  fs.writeFileSync(path.join(back, "meta.json"), JSON.stringify({ direction: "back", cwd: process.cwd(), createdAt: new Date().toISOString(), codexSessionId: "cx-1" }));
  const t = terminal(["y"]);
  const code = await runTwinjet([], { ...t, env: env({ FAKE_PCT: "97", FAKE_RESET_IN: "3600" }) });
  assert.equal(code, 0);
  const cx = calls()[1];
  assert.deepEqual(cx.argv.slice(0, 2), ["resume", "cx-1"]);
  assert.match(t.text(), /Claude resets at .+\. Run "twinjet" again after that to switch back\./);
});

test("e2e: answering no keeps Claude's exit code and starts no Codex", async () => {
  const t = terminal(["n"]);
  const code = await runTwinjet([], { ...t, env: env({ FAKE_PCT: "96", FAKE_CLAUDE_EXIT: "5" }) });
  assert.equal(code, 5);
  assert.deepEqual(calls().map((x) => x.cmd), ["claude"]);
});

test("e2e: checkpoint is written while Claude runs near the limit", async () => {
  const t = terminal([]);
  await runTwinjet([], { ...t, checkpointMs: 50, env: env({ FAKE_PCT: "91", FAKE_CLAUDE_SLEEP: "600" }) });
  assert.ok(fs.existsSync(path.join(process.env.TWINJET_HOME!, "handoffs", "proj-checkpoint", "HANDOFF.md")));
});

test("e2e: passthrough and --settings run plain claude", async () => {
  const t = terminal([]);
  assert.equal(await runTwinjet(["--version"], { ...t, env: env({ FAKE_CLAUDE_EXIT: "4" }) }), 4);
  assert.equal(await runTwinjet(["mcp", "list"], { ...t, env: env({}) }), 0);
  assert.equal(await runTwinjet(["--settings", "x.json"], { ...t, env: env({}) }), 0);
  assert.deepEqual(calls().map((x) => x.argv), [["--version"], ["mcp", "list"], ["--settings", "x.json"]]);
  assert.match(t.text(), /^Twinjet can't combine with --settings yet; running Claude without Twinjet\.\n$/);
});

test("e2e: -r keeps no --session-id but still finds the run; user status line passed via env", async () => {
  fs.mkdirSync(path.join(process.cwd(), ".claude"));
  fs.writeFileSync(path.join(process.cwd(), ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command: "printf USERLINE", padding: 2 } }));
  const status = path.join(tmp, "status.txt");
  const t = terminal(["n"]);
  await runTwinjet(["-r"], { ...t, env: env({ FAKE_PCT: "96", FAKE_STATUS_OUT: status }) });
  const a = calls()[0].argv;
  assert.ok(!a.includes("--session-id"));
  assert.equal(JSON.parse(a[a.indexOf("--settings") + 1]).statusLine.padding, 2);
  assert.match(fs.readFileSync(status, "utf8"), /^USERLINE/);
  assert.match(t.text(), /Continue in Codex\?/);
});

test("e2e: a handoff that cannot be built switches nothing and keeps Claude's code", async () => {
  const handoffs = path.join(process.env.TWINJET_HOME!, "handoffs");
  fs.mkdirSync(handoffs, { recursive: true });
  fs.chmodSync(handoffs, 0o555); // pack folder cannot be created
  const t = terminal(["y"]);
  const code = await runTwinjet([], { ...t, env: env({ FAKE_PCT: "96", FAKE_CLAUDE_EXIT: "6" }) });
  fs.chmodSync(handoffs, 0o755);
  assert.equal(code, 6);
  assert.deepEqual(calls().map((x) => x.cmd), ["claude"]);
  assert.match(t.text(), /Twinjet could not build the handoff: .+\. Nothing was switched\.\n$/);
});

test("e2e: a user-passed --session-id is used as is, not duplicated", async () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const t = terminal(["n"]);
  await runTwinjet(["--session-id", id], { ...t, env: env({ FAKE_PCT: "96" }) });
  const a = calls()[0].argv;
  assert.equal(a.filter((x) => x === "--session-id").length, 1);
  assert.match(t.text(), /Continue in Codex\?/);
});
