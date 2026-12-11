import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runTap, readRun, findRunByLaunch } from "../src/tap.ts";
import { codexBudget } from "../src/usage.ts";

const KEYS = ["TWINJET_HOME", "TWINJET_CODEX_HOME"];
let saved: Record<string, string | undefined>;
let tmp: string;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "twinjet-tap-"));
  process.env.TWINJET_HOME = path.join(tmp, "home");
  process.env.TWINJET_CODEX_HOME = path.join(tmp, "codex");
});
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const soon = () => Math.floor(Date.now() / 1000) + 3600;
const input = (cwd: string, pct?: number, sid = "s1", weekly = 10) =>
  JSON.stringify({
    session_id: sid, cwd, transcript_path: "/t.jsonl",
    ...(pct === undefined ? {} : { rate_limits: { five_hour: { used_percentage: pct, resets_at: soon() }, seven_day: { used_percentage: weekly, resets_at: soon() + 86400 } } }),
  });

test("records usage and keeps first cwd", async () => {
  await runTap(input("/a", 10), {});
  await runTap(input("/a/sub", 20), {});
  const r = readRun("s1")!;
  assert.equal(r.cwd, "/a");
  assert.equal(r.fiveHour?.pct, 20);
  assert.equal(r.transcriptPath, "/t.jsonl");
});

test("keeps last known usage when rate_limits missing", async () => {
  await runTap(input("/a", 42), {});
  await runTap(input("/a"), {});
  assert.equal(readRun("s1")!.fiveHour?.pct, 42);
  assert.equal(readRun("s1")!.sevenDay?.pct, 10);
});

test("passes user status line through unchanged", async () => {
  const out = await runTap(input("/a", 10), { TWINJET_USER_STATUSLINE: "printf hello" });
  assert.equal(out, "hello");
});

const BANNER = /Twinjet: Claude at 95% of its 5-hour limit\. Twinjet will offer Codex after this reply\.$/;

test("adds banner at threshold", async () => {
  // banner and passthrough checked apart: spawnSync of the user line can fail under heavy load
  assert.match(await runTap(input("/a", 95), {}), new RegExp("^" + BANNER.source));
  assert.ok(!(await runTap(input("/a", 94, "s2"), {})).includes("Twinjet will offer"));
});

test("banner goes under the user's status line", async () => {
  const at = await runTap(input("/a", 95), { TWINJET_USER_STATUSLINE: "printf hi" });
  assert.match(at, BANNER);
  if (at.startsWith("hi")) assert.match(at, /^hi\nTwinjet/);
});

test("weekly limit shows the banner too", async () => {
  assert.match(await runTap(input("/a", 10, "s3", 96), {}), /^Twinjet: Claude at 96% of its weekly limit\. Twinjet will offer Codex after this reply\.$/);
});

test("bad JSON still prints user status line", async () => {
  const out = await runTap("not json SECRETMARKER", { TWINJET_USER_STATUSLINE: "printf hello" });
  assert.equal(out, "hello");
  const log = fs.readFileSync(path.join(process.env.TWINJET_HOME!, "errors.log"), "utf8");
  assert.match(log, / tap /);
  assert.ok(!log.includes("SECRETMARKER"));
});

test("no resets_at means no Invalid Date banner", async () => {
  const out = await runTap(JSON.stringify({ session_id: "s9", rate_limits: { five_hour: { used_percentage: 96 } } }), {});
  assert.ok(!out.includes("Invalid"));
});

test("finds a run by the latest launch id it saw", async () => {
  await runTap(input("/a", 10, "s7"), { TWINJET_LAUNCH_ID: "L1" });
  await runTap(input("/a", 20, "s7"), { TWINJET_LAUNCH_ID: "L2" });
  assert.equal(findRunByLaunch("L2")?.sessionId, "s7");
  assert.equal(findRunByLaunch("L1"), undefined);
  assert.equal(findRunByLaunch("nope"), undefined);
});

const rollout = (day: string, name: string, lines: object[], mtime: number) => {
  const dir = path.join(process.env.TWINJET_CODEX_HOME!, "sessions", "2026", "12", day);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  fs.utimesSync(f, mtime, mtime);
};
const tc = (rl: object | null) => ({ type: "event_msg", payload: { type: "token_count", rate_limits: rl } });

test("codexBudget reads newest rollout, skipping null rate_limits", () => {
  assert.equal(codexBudget(), undefined);
  rollout("01", "rollout-a-1.jsonl", [tc({ primary: { used_percent: 11, resets_at: 100 }, secondary: null })], 1000);
  rollout("02", "rollout-b-2.jsonl", [
    tc({ primary: { used_percent: 20, resets_at: 200 }, secondary: { used_percent: 33, resets_at: 300 } }),
    tc(null),
  ], 2000);
  assert.deepEqual(codexBudget(), { pct: 33, resetsAt: 300 });
  rollout("03", "rollout-c-3.jsonl", [tc(null)], 3000); // newest has none -> falls back
  assert.deepEqual(codexBudget(), { pct: 33, resetsAt: 300 });
});
