// "What did the other engine do here since you last looked?" Answered for any launch, not only after a limit,
// and also for sessions that ran outside Twinjet.
import fs from "node:fs";
import path from "node:path";
import { parseClaudeTranscript } from "./claudeTranscript.ts";
import { codexSessionsIn, findCodexRolloutById, parseCodexRollout } from "./codexRollout.ts";
import { other, type Engine } from "./engines.ts";
import { allLedgers, readLedger, updateLedger, type Home, type Ledger, type Seen } from "./ledger.ts";
import { paths } from "./paths.ts";
import { claudeSessionsIn, claudeSlug, pastSessions, projectRoot, memoryNotes, notAProject, startCwd, workFolder } from "./project.ts";
import { takeSnapshot } from "./snapshot.ts";
import { readLaunch } from "./state.ts";
import { real } from "./util.ts";

const SLACK = 120_000; // a CLI writes a few closing lines after its last reply
const OLD = 14 * 86400_000;

export function sessionFile(e: Engine, s: { sessionId: string; launchCwd: string } | undefined): string | undefined {
  if (!s) return undefined;
  if (e === "codex") return findCodexRolloutById(s.sessionId);
  const f = path.join(paths().claudeHome, "projects", claudeSlug(real(s.launchCwd)), `${path.basename(s.sessionId)}.jsonl`);
  return fs.existsSync(f) ? f : undefined;
}

export const sessionIdOf = (file: string) => path.basename(file).match(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i)?.[1];

const newest = (e: Engine, root: string) => (e === "claude" ? claudeSessionsIn(root) : codexSessionsIn(root, Date.now() - OLD))[0];

// Notes what this engine knows right now. Runs after every turn, so closing the terminal loses nothing.
export function recordSeen(launchId: string): { root: string; seen: Seen } | undefined {
  const s = readLaunch(launchId);
  if (!s?.sessionId || !s.turns) return undefined;
  return noteSeen(s.engine, s.sessionId, s.cwd, s.transcriptPath, s.updatedAt);
}
export function noteSeen(e: Engine, sessionId: string, launchCwd: string, transcript: string | undefined, at = Date.now()): { root: string; seen: Seen } {
  if (e === "claude" && transcript) launchCwd = startCwd(transcript) ?? launchCwd; // `claude --worktree` moves itself
  const root = projectRoot(e === "claude" ? workFolder(parseClaudeTranscript(transcript, launchCwd), launchCwd) : launchCwd);
  const seen: Seen = { sessionId, at, tree: takeSnapshot(root), launchCwd: real(launchCwd) };
  updateLedger(root, (l) => { if (!(l.seen[e] && l.seen[e].at > at)) l.seen[e] = seen; });
  return { root, seen };
}

export type News = { kind: "first" | "news"; from: Engine; sessionPath?: string; since?: { at: number; tree?: string }; toSessionPath?: string; sessions: number; notes: number };

// What `e` is missing about the project at root, or undefined when it is up to date.
export function newsFor(e: Engine, root: string, l: Ledger = readLedger(root)): News | undefined {
  const o = other(e);
  if (l.share[e] === false || notAProject(root)) return undefined;
  const mine = l.seen[e], theirs = l.seen[o];
  const native = newest(e, root), theirNative = newest(o, root);
  const theirLast = Math.max(theirs?.at ?? 0, theirNative?.m ?? 0);
  if (!theirLast || Date.now() - theirLast > OLD) return undefined;
  const sessionPath = (theirs && theirs.at + SLACK >= (theirNative?.m ?? 0) ? sessionFile(o, theirs) : undefined) ?? theirNative?.f;
  if (!sessionPath) return undefined;
  const myLast = Math.max(mine?.at ?? 0, native?.m ?? 0);
  if (!myLast) {
    const sessions = pastSessions(o, root).length;
    return sessions ? { kind: "first", from: o, sessionPath, sessions, notes: o === "claude" ? memoryNotes(root).length : 0 } : undefined;
  }
  if (theirLast <= myLast + SLACK && !(mine && theirs && theirs.at > mine.at)) return undefined;
  // only opened and closed: nothing to tell
  const t = o === "claude" ? parseClaudeTranscript(sessionPath, root) : parseCodexRollout(sessionPath);
  if (!t.user.length && !t.assistant.some(([w]) => Date.parse(w) > myLast)) return undefined;
  // the photo is only right if this engine did nothing outside Twinjet afterwards
  const tree = mine && (native?.m ?? 0) <= mine.at + SLACK ? mine.tree : undefined;
  return { kind: "news", from: o, sessionPath, since: { at: myLast, tree }, toSessionPath: sessionFile(e, mine) ?? native?.f, sessions: 1, notes: 0 };
}

// A conversation of `e` that the user left for the other engine, reachable from this folder.
export function waitingHome(e: Engine, cwd: string): { root: string; home: Home; at: number } | undefined {
  const here = real(cwd), root = projectRoot(cwd);
  return allLedgers().filter((l) => l.home?.engine === e && (l.home.launchCwd === here || l.root === root) && sessionFile(e, l.home))
    .map((l) => ({ root: l.root, home: l.home!, at: l.home!.at })).filter((x) => Date.now() - x.at < OLD).sort((a, b) => b.at - a.at)[0];
}
