import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { ask as askFor, askYesNo, dropTyped } from "./ask.ts";
import { newsFor, noteSeen, sessionFile, sessionIdOf, waitingHome, type News } from "./catchup.ts";
import { parseClaudeTranscript } from "./claudeTranscript.ts";
import { codexLimits } from "./codexRollout.ts";
import { neverHere, loadConfig } from "./config.ts";
import { cliPath, INSTALL, keptOptions, label, launchWiring, maker, other, passesThrough, type Engine } from "./engines.ts";
import { detectTestCommand } from "./evidence.ts";
import { buildHandoff } from "./handoff.ts";
import { readLedger, updateLedger, type Home } from "./ledger.ts";
import { ensureDirs, paths } from "./paths.ts";
import { cleanUp } from "./clean.ts";
import { endsIdle } from "./idle.ts";
import { notAProject, offLimits, projectRoot, startCwd, workFolder } from "./project.ts";
import { askKey, dueQuestion, readLaunch, updateLaunch, type Ask, type LaunchState } from "./state.ts";
import { takeSnapshot } from "./snapshot.ts";
import { restoreTerminal, stopChild } from "./terminal.ts";
import { rolloutFiles } from "./usage.ts";
import { logError, readRuns, real, when } from "./util.ts";

const flag = (argv: string[], names: string[]) => argv.some((a) => names.some((n) => a === n || a.startsWith(n + "=")));
const onPath = (bin: string, env: NodeJS.ProcessEnv) =>
  (env.PATH ?? "").split(path.delimiter).some((d) => { try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; } });

// How full an engine was when it was last used, or undefined when nothing recent says.
export function budget(e: Engine): { pct: number; resetsAt: number } | undefined {
  const now = Date.now() / 1000;
  const full = (w: { fiveHour?: { pct: number; resetsAt: number }; sevenDay?: { pct: number; resetsAt: number } }) =>
    [w.fiveHour, w.sevenDay].filter((x) => !!x).map((x) => (x.resetsAt > now ? x : { pct: 0, resetsAt: x.resetsAt })).sort((a, b) => b.pct - a.pct)[0];
  if (e === "claude") { const r = readRuns().filter((x) => x.fiveHour || x.sevenDay).sort((a, b) => b.updatedAt - a.updatedAt)[0]; return r && full(r); }
  for (const { f } of rolloutFiles(path.join(paths().codexHome, "sessions")).slice(0, 5)) { const b = full(codexLimits(f)); if (b) return b; }
}

const BIG = 100_000;
export type Io = { input?: NodeJS.ReadableStream; output?: NodeJS.WritableStream; env?: NodeJS.ProcessEnv; pollMs?: number; settleMs?: number };
type Launch = { engine: Engine; args: string[]; cwd: string; sessionId?: string; context?: string; prompt?: string; resume?: boolean; home?: Home; root?: string; reads?: string[] };

// Runs one engine in this tab and moves between the two when the user says yes.
export async function runEngine(first: Engine, argv: string[], io: Io = {}, start?: "switch"): Promise<number> {
  const input = io.input ?? process.stdin;
  const output = io.output ?? process.stdout;
  const env = io.env ?? process.env;
  const say = (s: string) => output.write(s + "\n");
  const interactive = io.input ? true : !!(process.stdin.isTTY && process.stdout.isTTY);

  // While a child runs it owns Ctrl-C and hangups; otherwise exit so process "exit" handlers kill test runs.
  let child: ChildProcess | undefined;
  const onInt = () => { if (!child) process.exit(130); };
  const onHup = () => { if (!child) process.exit(129); };
  const onTerm = () => { child?.kill("SIGTERM"); process.exit(143); };
  process.on("SIGINT", onInt);
  process.on("SIGHUP", onHup);
  process.on("SIGTERM", onTerm);

  const run = (cmd: string, args: string[], childEnv: NodeJS.ProcessEnv, cwd: string, watch?: (c: ChildProcess) => () => void) => {
    const began = Date.now();
    return new Promise<{ code: number; error?: Error; ms: number }>((resolve) => {
      const c = spawn(cmd, args, { stdio: "inherit", env: childEnv, cwd });
      child = c;
      const unwatch = watch?.(c);
      const done = (r: { code: number; error?: Error }) => { child = undefined; unwatch?.(); resolve({ ...r, ms: Date.now() - began }); };
      c.on("error", (error) => done({ code: 127, error }));
      c.on("exit", (code, sig) => done({ code: code ?? 128 + (sig ? os.constants.signals[sig] : 0) }));
    });
  };
  const plain = async () => (await run(first, argv, env, process.cwd())).code;

  // Leaves `from`, writes the handoff, and returns how to open `to`. undefined: nothing was switched.
  const cross = async (from: Engine, s: { sessionId?: string; transcriptPath?: string; cwd: string; resetsAt?: number }, why: "limit" | "choice", o: { back?: { home: Home; root: string }; root?: string; live?: boolean } = {}): Promise<Launch | undefined> => {
    const to = other(from), { back, live } = o;
    const work = back?.root ?? o.root ?? projectRoot(from === "claude" ? workFolder(parseClaudeTranscript(s.transcriptPath, s.cwd), s.cwd) : s.cwd);
    if (offLimits(from === "claude" ? parseClaudeTranscript(s.transcriptPath, s.cwd) : undefined, work)) { say("This conversation also worked in a folder where Twinjet is turned off, so nothing was switched."); return undefined; }
    const l = readLedger(work);
    const target = back ? { sessionId: back.home.sessionId, launchCwd: back.home.launchCwd } : l.seen[to];
    const targetFile = sessionFile(to, target);
    const left = back ? back.home : l.seen[to]; // what `to` last saw, in the conversation it goes back to
    // Past the 1-hour cache, reopening a long conversation re-reads all of it out of the new limit.
    const held = to === "claude" && back && targetFile && Date.now() - back.home.at > 3600_000 ? parseClaudeTranscript(targetFile, target!.launchCwd).tokens ?? 0 : 0;
    const fresh = held >= BIG && (await askFor(`Your old conversation is long: reopening it re-reads about ${Math.round(held / 1000)}k tokens of your new limit.\n  1  reopen it, with everything Claude remembers\n  2  start a new one from the written handoff (much cheaper)\nWhich one? [1/2]`, { 1: "1", 2: "2" }, "1", input, output)) === "2";
    const cmd = detectTestCommand(work);
    say(cmd ? `Writing the handoff (running ${cmd}, up to 1 min)...` : "Writing the handoff...");
    try {
      const h = await buildHandoff({
        from, to, cwd: work, sessionPath: s.transcriptPath, runTests: true, why, previousDir: back?.home.dir,
        toSessionId: targetFile ? target?.sessionId : undefined, toSessionPath: targetFile,
        since: targetFile && left ? { at: left.at, tree: left.tree } : undefined,
        live,
        fresh, knowsProject: !fresh && !!targetFile && l.briefed[to] === target?.sessionId,
      });
      // After the tests, so files they wrote don't count as news. Not for an engine that stopped earlier: edits since then are news to it.
      if (s.sessionId && live) noteSeen(from, s.sessionId, s.cwd, s.transcriptPath);
      updateLedger(work, (x) => {
        x.share[to] ??= true;
        if (back) delete x.home;
        else if (s.sessionId) x.home = { engine: from, sessionId: s.sessionId, launchCwd: real(s.cwd), resetsAt: s.resetsAt, dir: h.dir, ...(x.seen[from]?.sessionId === s.sessionId ? { at: x.seen[from]!.at, tree: x.seen[from]!.tree } : { at: Date.now(), tree: takeSnapshot(work) }) };
      });
      const { rules, notes, sessions } = h.shared;
      say(`${label(to)} gets: what is done, tested, failing and next${rules ? `, ${rules} rules file${rules > 1 ? "s" : ""}` : ""}${notes ? `, ${notes} saved note${notes > 1 ? "s" : ""}` : ""}${sessions ? `, ${sessions} earlier session${sessions > 1 ? "s" : ""}` : ""}.`);
      say(`Read it yourself: ${h.dir}/HANDOFF.md`);
      return { engine: to, args: [], cwd: targetFile ? target!.launchCwd : work, sessionId: targetFile && !fresh ? target!.sessionId : undefined, resume: !!targetFile && !fresh, prompt: h.prompt, reads: [h.dir, ...(back ? [back.home.dir] : [])], home: back ? undefined : readLedger(work).home, root: work };
    } catch (e) {
      logError("handoff", e);
      say(`Twinjet could not write the handoff: ${e instanceof Error ? e.message : String(e)}. Nothing was switched.`);
    }
  };

  // Before an engine opens: go back to a waiting conversation, or tell it what it missed.
  const opening = async (e: Engine): Promise<Launch> => {
    const cwd = process.cwd();
    const base: Launch = { engine: e, args: argv, cwd };
    const resumes = flag(argv, ["-r", "--resume", "-c", "--continue", "--session-id", "--from-pr"]) || argv[0] === "resume";
    if (!argv.length) {
      const w = waitingHome(e, cwd);
      if (w && !off(w.root, cwd)) {
        const o = other(e), t = readLedger(w.root).seen[o];
        const file = sessionFile(o, t);
        if (w.home.resetsAt && w.home.resetsAt * 1000 > Date.now()) say(`${label(e)}'s limit resets ${when(w.home.resetsAt)}.`);
        if (file && await askYesNo(`Go back to your ${label(e)} conversation about ${path.basename(w.root)} (left ${when(w.at / 1000)}), caught up on what ${label(o)} did? [y/n]`, input, output)) {
          const b = await cross(o, { sessionId: t!.sessionId, transcriptPath: file, cwd: t!.launchCwd }, "choice", { back: w });
          if (b) return b;
        } else updateLedger(w.root, (l) => { delete l.home; });
      }
    }
    const root = projectRoot(cwd);
    if (off(root, cwd) || readLedger(root).share[e] === false) return base;
    const n: News | undefined = newsFor(e, root);
    const hasPrompt = e === "codex" && argv.length > 0; // Codex takes background only as its first message
    if (!n || hasPrompt) return base;
    const share = readLedger(root).share[e];
    const F = label(n.from), T = label(e);
    if (share === undefined) {
      say(n.kind === "first" ? `${T} is new to ${path.basename(root)}. ${F} knows it from ${n.sessions} session${n.sessions > 1 ? "s" : ""}${n.notes ? ` and ${n.notes} saved note${n.notes > 1 ? "s" : ""}` : ""}.`
        : `${F} worked on ${path.basename(root)} since ${T} last did.`);
      const ok = await askYesNo(`Keep both up to date in this project? This shares ${F}'s work here with ${maker(e)}. [y/n]`, input, output);
      updateLedger(root, (l) => { l.share[e] = ok; });
      if (!ok) { say("OK. Twinjet won't ask again here. To change that: twinjet config share"); return base; }
    }
    try {
      const h = await buildHandoff({ from: n.from, to: e, cwd: root, sessionPath: n.sessionPath, runTests: false, since: n.since, toSessionPath: n.toSessionPath, why: "choice", knowsProject: resumes && !!readLedger(root).briefed[e] });
      say(`Twinjet: ${T} is caught up on ${F}'s work here. Read it yourself: ${h.dir}/HANDOFF.md`);
      if (e === "codex") return { ...base, args: [], prompt: `${h.note}\nReply with one short line saying you are caught up, then wait for me.`, root };
      const context = path.join(h.dir, "note.txt");
      fs.writeFileSync(context, h.note, { mode: 0o600 });
      return { ...base, context, root, reads: [h.dir] };
    } catch (x) { logError("catch-up", x); say("Twinjet could not prepare the catch-up, so this starts without it. Details: ~/.twinjet/errors.log"); }
    return base;
  };

  try {
    if (!start && (!interactive || passesThrough(first, argv))) return await plain(); // piped or redirected: nobody can answer a question
    try { ensureDirs(); } catch (e) {
      logError("dirs", e);
      say(`Twinjet can't write to ${paths().home}; running ${label(first)} without it.`);
      return await plain();
    }
    if (!start && (off(projectRoot(process.cwd()), process.cwd()) || env.TWINJET_LAUNCH_ID)) return await plain(); // the second case: started from inside another session
    try { cleanUp(); } catch (e) { logError("clean", e); }
    const { threshold } = loadConfig();
    const asked: string[] = [];
    const { kept, dropped } = keptOptions(first, argv); // the user's own options come back with their conversation

    const withOptions = (l: Launch | undefined): Launch | undefined => (l && l.engine === first ? { ...l, args: kept } : l);
    let next: Launch;
    if (start === "switch") {
      const root = projectRoot(process.cwd()), l = readLedger(root), from = other(first);
      const seen = l.seen[from], n = newsFor(first, root, l);
      const file = n?.sessionPath ?? sessionFile(from, seen);
      if (off(root, process.cwd())) { say("Twinjet is turned off in this folder. To turn it on: twinjet config never-handoff"); return 1; }
      if (!onPath(first, env)) { say(`${label(first)} isn't installed. Install it: ${INSTALL[first]}`); return 1; }
      if (!file) { say(`No ${label(from)} session was found for this folder, so there is nothing to hand over.`); return 1; }
      if (!(await askYesNo(`Continue ${label(from)}'s work on ${path.basename(root)} in ${label(first)}? This shares it with ${maker(first)}. [y/n]`, input, output))) return 0;
      const c = await cross(from, { sessionId: sessionIdOf(file), transcriptPath: file, cwd: (from === "claude" ? startCwd(file) : seen && file.includes(seen.sessionId) ? seen.launchCwd : undefined) ?? root }, "choice",
        { root, back: l.home?.engine === first && sessionFile(first, l.home) ? { home: l.home, root } : undefined });
      if (!c) return 1;
      next = c;
    } else next = await opening(first);

    for (;;) {
      const { engine } = next;
      const launchId = randomUUID();
      const wiring = launchWiring(engine, next.cwd, next.reads);
      if (wiring.warn) say(wiring.warn);
      let sessionId = next.sessionId;
      let args: string[];
      if (engine === "claude") {
        let id: string[] = [];
        if (next.resume) id = ["--resume", sessionId!];
        else if (!flag(next.args, ["-r", "--resume", "-c", "--continue", "--session-id", "--from-pr"])) id = ["--session-id", (sessionId = randomUUID())];
        // some options take every word after them (--mcp-config a b c), so the prompt never comes right after the user's own
        args = next.prompt ? [...next.args, ...wiring.args, ...id, next.prompt] : [...wiring.args, ...id, ...next.args];
      } else args = [...(next.resume ? ["resume", sessionId!] : []), ...wiring.args, ...next.args, ...(next.prompt ? [next.prompt] : [])];
      const cwd = next.cwd, home = next.home;
      const childEnv = { ...env, ...wiring.env, TWINJET_LAUNCH_ID: launchId, TWINJET_ENGINE: engine, TWINJET_CWD: cwd, TWINJET_CLI: cliPath(), ...(next.context ? { TWINJET_CONTEXT: next.context } : {}) };
      updateLaunch(launchId, (s) => ({ ...s, engine, cwd, sessionId, asked: [...asked], home: home?.resetsAt ? { resetsAt: home.resetsAt } : undefined }), childEnv);

      let ask: Ask | undefined;
      const r = await run(engine, args, childEnv, cwd, (c) => {
        let busy = false, refused = 0;
        let late: { turn: number; ask: Ask } | undefined;
        const timer = setInterval(async () => {
          if (busy) return;
          const s = readLaunch(launchId);
          if (!s || s.busy || s.updatedAt === refused) return;
          // Claude reports its usage a moment after the reply ends, so look again shortly after the hook did.
          // Never later than that: a question must not appear while the user is typing.
          if (!s.ask && s.turns && Date.now() - s.updatedAt < 10_000) { const a = dueQuestion(s, threshold, s.updatedAt); if (a?.kind === "switch") late = { turn: s.updatedAt, ask: a }; }
          const due = s.ask ?? (late?.turn === s.updatedAt ? late.ask : undefined);
          if (!due) return;
          busy = true;
          if (!ready(s, io.settleMs ?? 1500)) {}
          else if (!worthAsking(s, due, engine, env)) refused = s.updatedAt; // look again after the next turn
          else { ask = due; clearInterval(timer); await stopChild(c); }
          busy = false;
        }, io.pollMs ?? 500);
        return () => clearInterval(timer);
      });
      const s = readLaunch(launchId);
      const failedFast = !!r.error || (r.code !== 0 && r.ms < 3000 && !s?.turns);
      if (failedFast && next.resume && next.prompt) { // the old conversation is gone: open a new one instead
        next = { ...next, resume: false, sessionId: undefined, cwd: next.root ?? cwd };
        continue;
      }
      if (failedFast && next.prompt) { say(`${label(engine)} could not start. Your handoff is at ${paths().handoffs}`); return r.code || 1; }
      if (s?.turns && s.sessionId && next.root) { const id = s.sessionId, root = next.root; updateLedger(root, (l) => { l.briefed[engine] = id; }); }
      if (failedFast && next.resume) say(`Your ${label(engine)} conversation did not reopen. Try: ${engine === "claude" ? "claude --resume" : "codex resume"} ${sessionId}`);
      const file = s?.transcriptPath;
      const here = { sessionId: s?.sessionId, transcriptPath: s?.transcriptPath ?? (s?.sessionId ? sessionFile(engine, { sessionId: s.sessionId, launchCwd: cwd }) : undefined), cwd };

      if (!ask) { // the user closed it
        if (s?.turns && here.sessionId) try { noteSeen(engine, here.sessionId, cwd, here.transcriptPath); } catch (e) { logError("seen", e); }
        if (home && s?.turns) say(`When you want ${label(home.engine)} again, run ${home.engine} here. Twinjet will offer your earlier conversation, caught up.`);
        return r.code;
      }

      restoreTerminal(output, engine);
      await dropTyped(input);
      const again = engine === first ? kept : [];
      if (engine === first && dropped.length) say(`If ${label(engine)} reopens, it will be without: ${dropped.join(" ")}`);
      const reopen: Launch = { engine, args: again, cwd: (engine === "claude" && file && startCwd(file)) || cwd, sessionId: here.sessionId, resume: true, home, root: next.root };
      const to = other(engine);
      if (ask.kind === "back" && home) {
        asked.push(`back:${home.resetsAt}`);
        const root = next.root ?? projectRoot(cwd);
        next = (await askYesNo(`${label(home.engine)}'s limit has reset. Switch back to it? [y/n]`, input, output)) ? withOptions(await cross(engine, here, "limit", { back: { home, root }, live: true })) ?? reopen : reopen;
        continue;
      }
      if (ask.kind === "switch") {
        // one answer covers every window that is over the line now, so a no isn't followed by the same question
        for (const [window, w] of [["5-hour", s!.fiveHour], ["weekly", s!.sevenDay]] as const) if (w && w.pct >= threshold) asked.push(askKey(engine, { window, ...w }));
        asked.push(askKey(engine, ask));
        say(`${label(engine)} is at ${Math.round(ask.pct)}% of its ${ask.window} limit (resets ${when(ask.resetsAt)}).`);
      }
      const b = budget(to);
      say(`${label(to)} budget left: ${b ? `${Math.max(0, Math.round(100 - b.pct))}%` : "unknown"}`);
      const work = (home && next.root) || projectRoot(engine === "claude" ? workFolder(parseClaudeTranscript(here.transcriptPath, cwd), cwd) : cwd);
      say(`Saying yes shares ${notAProject(work) ? "this conversation" : `your work on ${path.basename(work)}`} with ${maker(to)}.`);
      const yes = await askYesNo(`${home ? "Go back" : "Continue"} in ${label(to)}? [y/n]`, input, output);
      next = yes ? withOptions(await cross(engine, { ...here, resetsAt: ask.kind === "switch" ? ask.resetsAt : undefined }, ask.kind === "switch" ? "limit" : "choice", { live: true, root: work, back: home && { home, root: work } })) ?? reopen : reopen;
    }
  } finally {
    process.removeListener("SIGINT", onInt);
    process.removeListener("SIGHUP", onHup);
    process.removeListener("SIGTERM", onTerm);
  }
}

// "Never hand off" can be set on the project, or on just the folder the user is in.
const off = (root: string, cwd: string) => neverHere(root) || neverHere(cwd);

const HOOKS_MS = 120_000; // an older Claude Code may never say that its hooks have ended
// Between replies only: the session file has been quiet for a moment, so no reply or queued message is running.
function ready(s: LaunchState, settleMs: number): boolean {
  let m = 0;
  try { if (s.transcriptPath) m = fs.statSync(s.transcriptPath).mtimeMs; } catch {}
  const quiet = Date.now() - Math.max(m, s.updatedAt);
  if (quiet < settleMs) return false;
  const idle = endsIdle(s.engine, s.transcriptPath);
  return idle === "hooks" ? quiet >= HOOKS_MS : idle;
}

function worthAsking(s: LaunchState, a: Ask, e: Engine, env: NodeJS.ProcessEnv): boolean {
  if (!s.sessionId) return false;
  const session = e === "claude" ? parseClaudeTranscript(s.transcriptPath, s.cwd) : undefined;
  const work = projectRoot(session ? workFolder(session, s.cwd) : s.cwd);
  if (off(work, s.cwd) || offLimits(session, work)) return false;
  if (a.kind === "manual") return onPath(other(e), env);
  const full = a.kind === "switch" && a.pct >= 100;
  if (s.background && !full) return false; // stopping the CLI would kill a running dev server
  if (!onPath(other(e), env)) return false;
  if (a.kind === "switch" && (budget(other(e))?.pct ?? 0) >= 99) return false; // both are out: nothing to offer
  return true;
}
