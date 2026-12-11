import { spawn } from "node:child_process";
import { loadConfig } from "./config.ts";
import { codexLimits, findCodexRolloutById } from "./codexRollout.ts";
import type { Engine } from "./engines.ts";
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

export async function runHook(engine: Engine, payload: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (engine === "codex" && payload) {
    try { chainUserNotify(payload, env); } catch (e) { logError("hook", e); }
  }
  const id = env.TWINJET_LAUNCH_ID;
  if (!id) return;
  try {
    const d = parse(payload);
    let turn: (s: LaunchState) => LaunchState;
    if (engine === "claude") {
      turn = (s) => ({
        ...s,
        sessionId: typeof d.session_id === "string" ? d.session_id : s.sessionId,
        transcriptPath: typeof d.transcript_path === "string" ? d.transcript_path : s.transcriptPath,
        lastMessage: typeof d.last_assistant_message === "string" ? d.last_assistant_message : s.lastMessage,
      });
    } else {
      const thread = typeof d["thread-id"] === "string" ? d["thread-id"] : undefined;
      const lim = thread ? codexLimits(findCodexRolloutById(thread)) : {};
      turn = (s) => ({
        ...s,
        sessionId: thread ?? s.sessionId,
        lastMessage: typeof d["last-assistant-message"] === "string" ? d["last-assistant-message"] : s.lastMessage,
        fiveHour: lim.fiveHour ?? s.fiveHour,
        sevenDay: lim.sevenDay ?? s.sevenDay,
      });
    }
    const { threshold } = loadConfig();
    updateLaunch(id, (s) => {
      // another engine's windows say nothing about this one: start this engine's windows fresh
      const base = s.engine === engine ? s : withClaudeUsage({ ...s, engine, fiveHour: undefined, sevenDay: undefined });
      const n = { ...turn(base), cwd: s.cwd || env.TWINJET_CWD || "", turns: s.turns + 1 };
      const ask = dueQuestion(n, threshold, Date.now());
      return ask ? { ...n, ask } : n;
    }, env);
  } catch (e) {
    logError("hook", e);
  }
}
