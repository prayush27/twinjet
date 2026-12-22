import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseClaudeTranscript, taskStartIndex, rel } from "../src/claudeTranscript.ts";
import { findCodexSession, parseCodexRollout } from "../src/codexRollout.ts";

const FX = path.join(import.meta.dirname, "fixtures");
const CWD = "/work/demo";
const KEY = "TWINJET_CODEX_HOME";
let saved: string | undefined;
let tmp: string;
beforeEach(() => {
  saved = process.env[KEY];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "twinjet-parsers-"));
  process.env[KEY] = path.join(tmp, "codex");
});
afterEach(() => {
  saved === undefined ? delete process.env[KEY] : (process.env[KEY] = saved);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const claude = () => parseClaudeTranscript(path.join(FX, "claude-session.jsonl"), CWD);
const UUID = "0000aaaa-0000-0000-0000-000000000001";
function installRollout(cwd: string, name = `rollout-2026-01-01T11-00-00-${UUID}.jsonl`) {
  const dir = path.join(tmp, "codex", "sessions", "2026", "01", "01");
  fs.mkdirSync(dir, { recursive: true });
  const text = fs.readFileSync(path.join(FX, "codex-rollout.jsonl"), "utf8").replace('"/work/demo"', JSON.stringify(cwd));
  const p = path.join(dir, name);
  fs.writeFileSync(p, text);
  return p;
}

test("claude: strips reminders, skips sidechain, meta and malformed lines", () => {
  const s = claude();
  assert.deepEqual(s.user.map((u) => u[1]), ["what is a monad?", "Add a greet function to the demo project"]);
  assert.ok(!s.assistant.some((a) => a[1].includes("sidechain")));
  assert.equal(s.start, "2026-01-01T10:00:00.000Z");
});

test("claude: edited is relative, outside absolute, last-edit order", () => {
  assert.deepEqual(claude().edited, ["src/a.ts", "/elsewhere/b.ts"]);
});

test("claude: npm test event failed; todos and skill captured", () => {
  const s = claude();
  assert.equal(s.events.find((e) => e.tool === "Bash")?.ok, false);
  assert.equal(s.events.find((e) => e.tool === "Skill")?.ok, true);
  assert.equal(s.todos?.length, 1);
});

test("claude: taskStartIndex points at the task message", () => {
  assert.equal(taskStartIndex(claude(), CWD), 1);
  assert.equal(taskStartIndex(claude(), "/nowhere"), 0);
});

test("claude: modern transcripts with turnOrigin only", () => {
  const f = path.join(tmp, "t.jsonl");
  fs.writeFileSync(f, JSON.stringify({ type: "user", turnOrigin: "human", timestamp: "t", message: { content: "hi" } }) + "\n");
  assert.deepEqual(parseClaudeTranscript(f, CWD).user, [["t", "hi"]]);
});

test("claude: missing or undefined path gives empty session", () => {
  for (const p of [undefined, path.join(tmp, "nope.jsonl")]) {
    const s = parseClaudeTranscript(p, CWD);
    assert.deepEqual([s.user, s.assistant, s.events, s.edited, s.todos], [[], [], [], [], null]);
  }
});

test("codex: parses patched, last, id, calls, messages", () => {
  const s = parseCodexRollout(installRollout(CWD));
  assert.deepEqual(s.patched, ["src/a.ts"]);
  assert.equal(s.last, "Greet is done.");
  assert.equal(s.id, UUID);
  assert.deepEqual(s.user.map((u) => u[1]), ["Finish the greet function"]);
  assert.ok(!s.user.some((u) => u[1].includes("AGENTS.md")));
  assert.equal(s.assistant.length, 1);
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[0].output, "a.ts");
});

test("codex: missing path gives empty session", () => {
  for (const p of [undefined, path.join(tmp, "nope.jsonl")]) {
    const s = parseCodexRollout(p);
    assert.deepEqual([s.user, s.assistant, s.calls, s.patched, s.last], [[], [], [], [], undefined]);
  }
});

test("findCodexSession matches cwd, ignores others and stale files", () => {
  const p = installRollout(CWD);
  assert.equal(findCodexSession(CWD, 0), p);
  assert.equal(findCodexSession("/other", 0), undefined);
  assert.equal(findCodexSession(CWD, Date.now() + 60_000), undefined);
});

test("findCodexSession ignores a rollout for another cwd", () => {
  installRollout("/other/place");
  assert.equal(findCodexSession(CWD, 0), undefined);
});

test("claude: taskStartIndex ignores sibling dir /work/demo2", () => {
  const f = path.join(tmp, "sib.jsonl");
  const ev = (t: string, id: string, p: string) => JSON.stringify({ type: "assistant", timestamp: t, message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: p } }] } });
  const um = (t: string, c: string) => JSON.stringify({ type: "user", turnOrigin: "human", timestamp: t, message: { content: c } });
  fs.writeFileSync(f, [um("2026-01-01T00:00:00Z", "other"), ev("2026-01-01T00:00:01Z", "a", "/work/demo2/x"), um("2026-01-01T00:01:00Z", "real"), ev("2026-01-01T00:01:01Z", "b", "/work/demo/y")].join("\n"));
  assert.equal(taskStartIndex(parseClaudeTranscript(f, CWD), CWD), 1);
});

test("rel: ..foo is inside, ../x is outside", () => {
  assert.equal(rel("/work/demo/..foo", CWD), "..foo");
  assert.equal(rel("/work/other/x", CWD), "/work/other/x");
  assert.equal(rel("/work/demo", CWD), "");
});

test("findCodexSession finds a rollout whose session_meta line exceeds 100 KB", () => {
  const p = installRollout(CWD);
  const lines = fs.readFileSync(p, "utf8").split("\n");
  const meta = JSON.parse(lines[0]);
  meta.payload.base_instructions = "x".repeat(150_000);
  lines[0] = JSON.stringify(meta);
  fs.writeFileSync(p, lines.join("\n"));
  assert.equal(findCodexSession(CWD, 0), p);
});

test("one tool call logged twice is one event with its result", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tj-dup-")), "s.jsonl");
  const use = (command: string) => ({ type: "assistant", timestamp: "2026-01-01T00:00:00Z", message: { content: [{ type: "tool_use", id: "x", name: "Bash", input: { command } }] } });
  fs.writeFileSync(f, [use("ls"), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x", content: "a" }] } }, use("cd /p && ls")].map((x) => JSON.stringify(x)).join("\n"));
  const { events } = parseClaudeTranscript(f, "/p");
  assert.deepEqual(events.map((e) => [e.input.command, e.ok, e.result]), [["cd /p && ls", true, "a"]]);
});

test("a compaction summary is Claude's, not the user's", () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tj-sum-")), "s.jsonl");
  fs.writeFileSync(f, JSON.stringify({ type: "user", turnOrigin: "human", isCompactSummary: true, timestamp: "t", message: { content: "This session is being continued" } }));
  const s = parseClaudeTranscript(f, "/p");
  assert.deepEqual([s.user, s.summary], [[], ["t", "This session is being continued"]]);
});
