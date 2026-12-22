import path from "node:path";
import { spawn } from "node:child_process";
import os from "node:os";
import { askYesNo } from "./ask.ts";
import { other, type Engine } from "./engines.ts";
import { clashes, install, isInstalled, rcFor, uninstall } from "./install.ts";
import { projectRoot } from "./project.ts";
import { runEngine } from "./session.ts";
import { readLaunch, updateLaunch } from "./state.ts";
import { lastEngine } from "./status.ts";
import { logError } from "./util.ts";

export async function installCmd(which: "install" | "uninstall"): Promise<number> {
  const rc = rcFor(process.env);
  if (!rc) { console.log("Twinjet can set up zsh, bash and fish. In other shells, run: twinjet claude, or twinjet codex."); return 1; }
  if (which === "uninstall") {
    console.log(uninstall(rc) ? `Removed from ${rc.file}. Open a new terminal to finish. Your handoffs are still in ~/.twinjet; delete that folder if you don't want them.` : `Nothing to remove from ${rc.file}.`);
    return 0;
  }
  if (isInstalled(rc)) { install(rc); console.log(`Already set up in ${rc.file}.`); return 0; }
  console.log(`This adds a short block to ${rc.file} so claude and codex start through Twinjet.\nThey look and work the same. Undo it any time with: twinjet uninstall`);
  if (!(await askYesNo("Add it? [y/n]", process.stdin, process.stdout))) return 0;
  install(rc);
  for (const c of clashes(rc)) console.log(`You already have an alias for ${c} in that file. It wins over Twinjet, so remove it or point it at: twinjet ${c}`);
  console.log("Done. Open a new terminal and use claude or codex as usual.");
  return 0;
}

export async function switchCmd(target: string | undefined): Promise<number> {
  if (target !== undefined && target !== "claude" && target !== "codex") { console.error("usage: twinjet switch [claude|codex]"); return 1; }
  const id = process.env.TWINJET_LAUNCH_ID;
  const s = id ? readLaunch(id) : undefined;
  if (id && s) { // typed inside a running session: the Twinjet around it takes over once the reply is done
    if (target === s.engine) { console.log(`You are already in ${target}.`); return 0; }
    updateLaunch(id, (x) => ({ ...x, ask: { kind: "manual" } }));
    console.log("Twinjet will ask as soon as this reply is finished.");
    return 0;
  }
  const from = lastEngine(projectRoot(process.cwd()));
  return runEngine((target as Engine) ?? other(from), [], {}, "switch");
}

// Twinjet must never be the reason claude or codex won't start.
export async function launch(e: Engine, argv: string[]): Promise<number> {
  try { return await runEngine(e, argv); } catch (x) {
    logError("launch", x);
    console.error(`Twinjet hit a problem (${path.join("~", ".twinjet", "errors.log")}). Starting ${e} without it.`);
    return new Promise((resolve) => spawn(e, argv, { stdio: "inherit" }).on("error", () => resolve(127)).on("exit", (c, sig) => resolve(c ?? 128 + (sig ? os.constants.signals[sig] : 0))));
  }
}
