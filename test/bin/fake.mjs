// Fake claude and codex for tests. FAKE_PLAN is a JSON list with one step per launch, whichever engine starts:
// { user, say, edit: [file, text], pct, week (weekly pct), resetIn, event, background, exitAfter, exit, turns: 0 }. No exitAfter: wait to be stopped.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
const e = process.env, argv = process.argv.slice(2), cmd = path.basename(process.argv[1]);
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const n = fs.readFileSync(e.FAKE_LOG, "utf8").split("\n").filter(Boolean).length;
const step = JSON.parse(e.FAKE_PLAN)[n] ?? { exitAfter: 0 };
const val = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const line = (f, o) => fs.appendFileSync(f, JSON.stringify(o) + "\n");
const now = () => new Date().toISOString(), cwd = process.cwd();
const reset = Math.floor(Date.now() / 1000) + (step.resetIn ?? 3600);
const log = { cmd, argv, cwd };
if (step.edit) fs.writeFileSync(path.join(cwd, step.edit[0]), step.edit[1]);
const abs = step.edit && path.join(cwd, step.edit[0]);

if (cmd === "claude") {
  const id = val("--resume") ?? val("--session-id") ?? randomUUID();
  const s = JSON.parse(val("--settings") ?? "{}");
  const dir = path.join(e.TWINJET_CLAUDE_HOME, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  const file = path.join(dir, `${id}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  const hook = (name, more) => s.hooks ? spawnSync("sh", ["-c", s.hooks[name][0].hooks[0].command], { encoding: "utf8", input: JSON.stringify({ hook_event_name: name, session_id: id, transcript_path: file, cwd, ...more }) }).stdout : "";
  const got = hook("SessionStart", { source: val("--resume") ? "resume" : "startup" });
  if (got) log.context = JSON.parse(got).hookSpecificOutput.additionalContext;
  line(e.FAKE_LOG, log);
  if (step.turns !== 0) {
    if (step.user) line(file, { type: "user", timestamp: now(), cwd, turnOrigin: "human", message: { content: step.user } });
    if (abs) line(file, { type: "assistant", timestamp: now(), cwd, message: { content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: abs } }] } }),
      line(file, { type: "user", timestamp: now(), cwd, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } });
    line(file, { type: "assistant", timestamp: now(), cwd, message: { content: [{ type: "text", text: step.say ?? "done" }], usage: { input_tokens: 5, cache_read_input_tokens: step.tokens ?? 1000 } } });
    const usage = () => s.statusLine && spawnSync("sh", ["-c", s.statusLine.command], { input: JSON.stringify({ session_id: id, cwd, transcript_path: file, ...(step.pct ? { rate_limits: { five_hour: { used_percentage: step.pct, resets_at: reset }, ...(step.week ? { seven_day: { used_percentage: step.week, resets_at: reset + 90000 } } : {}) } } : {}) }) });
    hook(step.event ?? "Stop", { last_assistant_message: step.say ?? "done", background_tasks: step.background ? [{}] : [], ...(step.event ? { error: "rate_limit" } : {}) });
    if (!step.noSummary) line(file, { type: "system", subtype: "stop_hook_summary", timestamp: now(), cwd }); // so does the real one, once its Stop hooks have ended
    nap(300); usage(); // the real Claude Code reports usage just after the reply has ended, not before
  }
} else {
  line(e.FAKE_LOG, log);
  if (step.wait) nap(step.wait);
  const notify = argv.find((a) => a.startsWith("notify="));
  const done = (thread, text) => { if (notify) { const [bin, ...rest] = JSON.parse(notify.slice(7)); spawnSync(bin, [...rest, JSON.stringify({ type: "agent-turn-complete", "thread-id": thread, cwd, "last-assistant-message": text })]); } };
  // The real Codex names each conversation in a hidden side thread, which reports a finished turn while the first reply is still running.
  if (!argv.includes("resume")) { done(randomUUID(), '{"title":"x"}'); nap(step.titleGap ?? 0); }
  const id = argv.includes("resume") ? argv[argv.indexOf("resume") + 1] : randomUUID();
  const dir = path.join(e.TWINJET_CODEX_HOME, "sessions", "2026", "01", "01");
  const file = path.join(dir, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) line(file, { type: "session_meta", timestamp: now(), payload: { id, cwd } });
  if (step.turns !== 0) {
    if (step.user) line(file, { type: "response_item", timestamp: now(), payload: { type: "message", role: "user", content: [{ type: "input_text", text: step.user }] } });
    if (abs) line(file, { type: "event_msg", timestamp: now(), payload: { type: "item_completed", item: { type: "FileChange", status: "completed", changes: { [abs]: { type: "update" } } } } });
    line(file, { type: "response_item", timestamp: now(), payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: step.say ?? "done" }] } });
    line(file, { type: "event_msg", timestamp: now(), payload: { type: "token_count", rate_limits: { primary: { used_percent: step.pct ?? 1, window_minutes: 10080, resets_at: reset }, secondary: null } } });
    done(id, step.say ?? "done");
  }
}
if (step.exitAfter !== undefined) setTimeout(() => process.exit(step.exit ?? 0), step.exitAfter);
else setTimeout(() => process.exit(99), 12000); // waits for SIGTERM
