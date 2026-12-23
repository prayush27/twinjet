import { spawn } from "node:child_process";
import { loadConfig } from "./config.ts";
import { codexLimits, findCodexRolloutById, isUserThread } from "./codexRollout.ts";
import type { Engine } from "./engines.ts";
import fs from "node:fs";
import { dueQuestion, updateLaunch, withClaudeUsage, type LaunchState } from "./state.ts";
import { logError } from "./util.ts";

// Codex's -c notify replaces the user's own notify: call theirs too, never waiting on it.
function chainUserNotify(json: string, env: NodeJS.ProcessEnv): void {
  const raw = env.TWINJET_USER_NOTIFY;
  if (!raw) return;
  let argv: unknown;
  try { argv = JSON.parse(raw); } catch {}
  if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === "string")) return logError("hook", "TWINJET_USER_NOTIFY is not a JSON string array");
  const child = spawn(argv[0], [...argv.slice(1), json], { detached: true, stdio: "ignore", env });
  child.on("error", (e: NodeJS.ErrnoException) => logError("hook", `user notify failed: ${e.code ?? "spawn error"}`));
  child.unref();
}

function parse(payload: string): any {
  let d: any;
  try { d = JSON.parse(payload); } catch {}
  if (!d || typeof d !== "object") throw new Error("invalid hook JSON"); // fixed text: never echo the payload into the log
  return d;
}

// Claude names the full window in the session file when a reply is cut off by the limit.
function limitFromTranscript(file: unknown): Pick<LaunchState, "fiveHour" | "sevenDay"> {
  if (typeof file !== "string") return {};
  try {
    const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n").slice(-20).reverse();
    for (const l of lines) {
      const q = l.includes("quotaLimits") && JSON.parse(l).quotaLimits;
      if (q && Number.isFinite(q.resetsAt)) return { [/seven|week/i.test(String(q.rateLimitType)) ? "sevenDay" : "fiveHour"]: { pct: 100, resetsAt: q.resetsAt } };
    }
  } catch {}
  return {};
}

// Returns what to print: Claude reads a SessionStart hook's output as background information.
export async function runHook(engine: Engine, payload: string, env: NodeJS.ProcessEnv): Promise<string> {
  if (engine === "codex" && payload) {
    try { chainUserNotify(payload, env); } catch (e) { logError("hook", e); }
  }
  const id = env.TWINJET_LAUNCH_ID;
  if (!id) return "";
  try {
    const d = parse(payload);
    if (engine === "claude" && d.hook_event_name === "SessionStart") {
      if (typeof d.session_id === "string") updateLaunch(id, (s) => ({ ...s, engine, sessionId: d.session_id, transcriptPath: typeof d.transcript_path === "string" ? d.transcript_path : s.transcriptPath }), env);
      if (!env.TWINJET_CONTEXT || !["startup", "resume"].includes(d.source)) return "";
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: fs.readFileSync(env.TWINJET_CONTEXT, "utf8").slice(0, 9500) } });
    }
    if (engine === "claude" && d.hook_event_name === "UserPromptSubmit") { // a new turn: whatever was due waits for its end
      updateLaunch(id, (s) => ({ ...s, busy: true, ask: s.ask?.kind === "manual" ? s.ask : undefined }), env);
      return "";
    }
    const cut = engine === "claude" && d.hook_event_name === "StopFailure" && d.error === "rate_limit" ? limitFromTranscript(d.transcript_path) : {};
    let turn: (s: LaunchState) => LaunchState;
    if (engine === "claude") {
      turn = (s) => ({
        ...s,
        sessionId: typeof d.session_id === "string" ? d.session_id : s.sessionId,
        transcriptPath: typeof d.transcript_path === "string" ? d.transcript_path : s.transcriptPath,
        lastMessage: typeof d.last_assistant_message === "string" ? d.last_assistant_message : s.lastMessage,
        background: Array.isArray(d.background_tasks) ? d.background_tasks.length : 0,
        ...cut,
      });
    } else {
      const thread = typeof d["thread-id"] === "string" ? d["thread-id"] : undefined;
      const file = thread ? findCodexRolloutById(thread) : undefined;
      if (!isUserThread(file)) return ""; // the user's own reply is still running
      const lim = codexLimits(file);
      turn = (s) => ({
        ...s,
        sessionId: thread ?? s.sessionId,
        transcriptPath: file,
        lastMessage: typeof d["last-assistant-message"] === "string" ? d["last-assistant-message"] : s.lastMessage,
        fiveHour: lim.fiveHour ?? s.fiveHour,
        sevenDay: lim.sevenDay ?? s.sevenDay,
      });
    }
    const { threshold } = loadConfig();
    updateLaunch(id, (s) => {
      // another engine's windows say nothing about this one: start this engine's windows fresh
      const base = s.engine === engine ? s : withClaudeUsage({ ...s, engine, fiveHour: undefined, sevenDay: undefined });
      const n = { ...turn(base), cwd: s.cwd || env.TWINJET_CWD || "", turns: s.turns + 1, busy: false };
      const ask = dueQuestion(n, threshold, Date.now());
      return { ...n, ask: s.ask?.kind === "manual" ? s.ask : ask };
    }, env);
    // The logbook photo can take a moment in a big project, and the CLI is waiting for this hook.
    if (env.TWINJET_CLI) spawn(process.execPath, [env.TWINJET_CLI, "seen", id], { detached: true, stdio: "ignore", env }).on("error", (e) => logError("seen", e)).unref();
  } catch (e) {
    logError("hook", e);
  }
  return "";
}
