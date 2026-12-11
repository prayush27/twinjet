import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dueQuestion, readLaunch, updateLaunch, type LaunchState } from "../src/state.ts";
import { codexLimits, findCodexRolloutById } from "../src/codexRollout.ts";
import { runHook } from "../src/hook.ts";
import { runTap } from "../src/tap.ts";

const KEYS = ["TWINJET_HOME", "TWINJET_CODEX_HOME", "TWINJET_CLAUDE_HOME"];
let saved: Record<string, string | undefined>;
let tmp: string;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "twinjet-hook-"));
  process.env.TWINJET_HOME = path.join(tmp, "home");
  process.env.TWINJET_CODEX_HOME = path.join(tmp, "codex");
  process.env.TWINJET_CLAUDE_HOME = path.join(tmp, "claude");
});
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;
const base = (over: Partial<LaunchState> = {}): LaunchState => ({ launchId: "L", engine: "claude", cwd: "/a", turns: 1, asked: [], updatedAt: 0, ...over });
const future = NOW / 1000 + 3600;

test("dueQuestion: no usage asks nothing", () => {
  assert.equal(dueQuestion(base(), 95, NOW), undefined);
});

test("dueQuestion: 5-hour at threshold with a future reset asks to switch", () => {
  assert.deepEqual(dueQuestion(base({ fiveHour: { pct: 95, resetsAt: future } }), 95, NOW), { kind: "switch", window: "5-hour", pct: 95, resetsAt: future });
  assert.equal(dueQuestion(base({ fiveHour: { pct: 94, resetsAt: future } }), 95, NOW), undefined);
  assert.equal(dueQuestion(base({ fiveHour: { pct: 99, resetsAt: NOW / 1000 - 1 } }), 95, NOW), undefined);
});

test("dueQuestion: already-asked window asks nothing", () => {
  assert.equal(dueQuestion(base({ fiveHour: { pct: 97, resetsAt: future }, asked: [`claude:5-hour:${future}`] }), 95, NOW), undefined);
});

test("dueQuestion: both windows full picks the later reset", () => {
  const q = dueQuestion(base({ fiveHour: { pct: 96, resetsAt: future }, sevenDay: { pct: 96, resetsAt: future + 86400 } }), 95, NOW);
  assert.deepEqual(q, { kind: "switch", window: "weekly", pct: 96, resetsAt: future + 86400 });
});

test("dueQuestion: home past its reset asks to go back, once", () => {
  const home = { engine: "claude" as const, sessionId: "s1", resetsAt: NOW / 1000 - 10, previousDir: "/h" };
  const s = base({ engine: "codex", home, fiveHour: { pct: 99, resetsAt: future } });
  assert.deepEqual(dueQuestion(s, 95, NOW), { kind: "back" });
  assert.deepEqual(dueQuestion({ ...s, asked: [`back:${home.resetsAt}`] }, 95, NOW), { kind: "switch", window: "5-hour", pct: 99, resetsAt: future });
  assert.equal(dueQuestion({ ...s, fiveHour: undefined, asked: [`back:${home.resetsAt}`] }, 95, NOW), undefined);
});

const env = (engine: string, extra: Record<string, string> = {}) => ({ TWINJET_LAUNCH_ID: "L1", TWINJET_ENGINE: engine, TWINJET_CWD: "/proj", ...extra });
const soon = () => Math.floor(Date.now() / 1000) + 3600;

test("claude hook: tap usage at 96 plus Stop sets a switch ask and stores the reply", async () => {
  const tapOut = await runTap(JSON.stringify({ session_id: "s1", cwd: "/proj", transcript_path: "/t.jsonl", rate_limits: { five_hour: { used_percentage: 96, resets_at: soon() } } }), env("claude"));
  assert.match(tapOut, /^Twinjet: Claude at 96% of its 5-hour limit\. Twinjet will offer Codex after this reply\.$/);
  await runHook("claude", JSON.stringify({ session_id: "s1", transcript_path: "/t.jsonl", cwd: "/proj", hook_event_name: "Stop", last_assistant_message: "done here" }), env("claude"));
  const s = readLaunch("L1")!;
  assert.equal(s.ask?.kind, "switch");
  assert.equal(s.lastMessage, "done here");
  assert.equal(s.sessionId, "s1");
  assert.equal(s.transcriptPath, "/t.jsonl");
  assert.equal(s.cwd, "/proj");
  assert.equal(s.turns, 1);
});

const THREAD = "0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000";
const codexRollout = (rl: object | null, pad = "") => {
  const dir = path.join(process.env.TWINJET_CODEX_HOME!, "sessions", "2026", "12", "11");
  fs.mkdirSync(dir, { recursive: true });
  const tc = (r: object | null) => JSON.stringify({ type: "event_msg", payload: { type: "token_count", rate_limits: r } });
  fs.writeFileSync(path.join(dir, `rollout-2026-12-11T10-00-00-${THREAD}.jsonl`), [tc({ primary: { used_percent: 5, window_minutes: 300, resets_at: 1 } }), pad, tc(rl), tc(null)].join("\n") + "\n");
};
const notify = (msg = "ok") => JSON.stringify({ type: "agent-turn-complete", "thread-id": THREAD, "turn-id": "t1", cwd: "/proj", "input-messages": ["hi"], "last-assistant-message": msg });

test("codex hook: reads the thread's rollout and sets a switch ask", async () => {
  const r = soon();
  codexRollout({ primary: { used_percent: 97, window_minutes: 300, resets_at: r }, secondary: { used_percent: 40, window_minutes: 10080, resets_at: r + 86400 } });
  await runHook("codex", notify("codex says hi"), env("codex"));
  const s = readLaunch("L1")!;
  assert.equal(s.fiveHour?.pct, 97);
  assert.equal(s.fiveHour?.resetsAt, r);
  assert.equal(s.sevenDay?.pct, 40);
  assert.equal(s.engine, "codex");
  assert.equal(s.sessionId, THREAD);
  assert.equal(s.lastMessage, "codex says hi");
  assert.deepEqual(s.ask, { kind: "switch", window: "5-hour", pct: 97, resetsAt: r });
});

test("codex hook: chains the user's own notify with the JSON as last arg", async () => {
  const out = path.join(tmp, "rec.out");
  const rec = path.join(tmp, "rec.sh");
  fs.writeFileSync(rec, `#!/bin/sh\nprintf '%s\\n' "$@" > "${out}.tmp" && mv "${out}.tmp" "${out}"\n`, { mode: 0o755 });
  const json = notify();
  await runHook("codex", json, env("codex", { TWINJET_USER_NOTIFY: JSON.stringify([rec, "turn-ended"]) }));
  const until = Date.now() + 2000;
  while (!fs.existsSync(out) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  assert.equal(fs.readFileSync(out, "utf8"), `turn-ended\n${json}\n`);
});

test("bad JSON never throws and logs without the payload", async () => {
  await runHook("claude", "not json SECRETMARKER", env("claude"));
  await runHook("codex", "{bad SECRETMARKER", env("codex", { TWINJET_USER_NOTIFY: "[nope SECRETMARKER" }));
  const log = fs.readFileSync(path.join(process.env.TWINJET_HOME!, "errors.log"), "utf8");
  assert.match(log, / hook /);
  assert.ok(!log.includes("SECRETMARKER"));
});

test("no launch id does nothing", async () => {
  await runHook("claude", JSON.stringify({ session_id: "s1", last_assistant_message: "x" }), {});
  assert.ok(!fs.existsSync(path.join(process.env.TWINJET_HOME!, "runs")));
});

test("codex limits: found past a >1 MB rollout via the tail; non-UUID ids are refused", () => {
  const pad = Array.from({ length: 12000 }, (_, i) => JSON.stringify({ type: "response_item", payload: { type: "message", text: "x".repeat(100) + i } })).join("\n");
  codexRollout({ primary: { used_percent: 88, window_minutes: 10080, resets_at: 5 }, secondary: { used_percent: 1, window_minutes: 60, resets_at: 6 } }, pad);
  const f = findCodexRolloutById(THREAD)!;
  assert.ok(fs.statSync(f).size > 1024 * 1024);
  assert.deepEqual(codexLimits(f), { sevenDay: { pct: 88, resetsAt: 5 } });
  assert.equal(findCodexRolloutById("../../etc"), undefined);
  assert.equal(findCodexRolloutById("0199aaaa-bbbb-4ccc-8ddd-eeeeffff9999"), undefined);
});

test("codex hook after claude: claude's windows do not carry over", async () => {
  await runTap(JSON.stringify({ session_id: "s1", cwd: "/proj", rate_limits: { five_hour: { used_percentage: 96, resets_at: soon() } } }), env("claude"));
  updateLaunch("L1", (s) => s, env("claude"));
  assert.equal(readLaunch("L1")!.fiveHour?.pct, 96);
  const dir = path.join(process.env.TWINJET_CODEX_HOME!, "sessions", "2026", "12", "11");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `rollout-x-${THREAD}.jsonl`), JSON.stringify({ type: "event_msg", payload: { type: "token_count", rate_limits: null } }) + "\n");
  await runHook("codex", notify(), env("codex"));
  const s = readLaunch("L1")!;
  assert.equal(s.engine, "codex");
  assert.equal(s.ask, undefined);
  assert.equal(s.fiveHour, undefined);
});
