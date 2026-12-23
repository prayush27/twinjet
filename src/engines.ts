import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { paths } from "./paths.ts";

export type Engine = "claude" | "codex";
export const ENGINES: Engine[] = ["claude", "codex"];
export const label = (e: Engine) => (e === "claude" ? "Claude Code" : "Codex");
export const other = (e: Engine): Engine => (e === "claude" ? "codex" : "claude");
export const maker = (e: Engine) => (e === "claude" ? "Anthropic" : "OpenAI");
export const INSTALL: Record<Engine, string> = { claude: "npm i -g @anthropic-ai/claude-code", codex: "npm i -g @openai/codex" };

// These don't open a normal conversation in this tab, so Twinjet stays out of the way.
const PASS: Record<Engine, { flags: Set<string>; commands: Set<string> }> = {
  claude: {
    flags: new Set(["-p", "--print", "-h", "--help", "-v", "--version", "--bg", "--background", "--bare", "--cloud", "--teleport", "--settings"]),
    commands: new Set(["agents", "attach", "auth", "config", "daemon", "doctor", "import", "install", "kill", "logs", "mcp", "plugin", "plugins", "remote-control", "respawn", "rm", "setup-token", "stop", "ultrareview", "update", "upgrade"]),
  },
  codex: {
    flags: new Set(["-h", "--help", "-V", "--version", "--remote"]),
    commands: new Set(["agents", "exec", "e", "review", "login", "logout", "mcp", "mcp-server", "plugin", "app-server", "remote-control", "app", "completion", "update", "doctor", "sandbox", "debug", "queue", "archive", "delete", "migrate-rollouts", "migrate-nfs-db", "unarchive", "fork", "exec-server", "features", "cloud", "apply", "help"]),
  },
};
export function passesThrough(e: Engine, argv: string[]): boolean {
  const end = argv.indexOf("--");
  return PASS[e].commands.has(argv[0]) || (end < 0 ? argv : argv.slice(0, end)).some((a) => PASS[e].flags.has(a.split("=")[0]));
}

// The options worth keeping when the same conversation reopens. [takes a value, takes none]
const KEEP: Record<Engine, [Set<string>, Set<string>]> = {
  claude: [new Set(["--model", "--permission-mode", "--add-dir", "--append-system-prompt", "--append-system-prompt-file", "--system-prompt", "--system-prompt-file", "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools", "--mcp-config", "--agent", "--agents", "--effort", "--fallback-model", "--plugin-dir", "--setting-sources", "--betas"]),
    new Set(["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--strict-mcp-config", "--ide", "--chrome", "--no-chrome", "--verbose", "--disable-slash-commands"])],
  codex: [new Set(["-m", "--model", "-c", "--config", "-s", "--sandbox", "-a", "--ask-for-approval", "-p", "--profile", "--enable", "--disable", "--add-dir", "--local-provider"]),
    new Set(["--oss", "--search", "--full-auto", "--no-alt-screen", "--dangerously-bypass-approvals-and-sandbox", "--strict-config"])],
};
const MANY = new Set(["--add-dir", "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools", "--mcp-config", "--betas"]);
export function keptOptions(e: Engine, argv: string[]): { kept: string[]; dropped: string[] } {
  const [valued, plain] = KEEP[e], gone = new Set(["-r", "--resume", "-c", "--continue", "--session-id", "--from-pr", "--fork-session", "--last", "-n", "--name", "-w", "--worktree"]);
  const kept: string[] = [], dropped: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], name = a.split("=")[0];
    if (a === "--") break; // only the prompt follows
    if (plain.has(a) || (valued.has(name) && a.includes("="))) kept.push(a);
    else if (valued.has(a)) {
      kept.push(a);
      if (i + 1 < argv.length) kept.push(argv[++i]);
      // a list option also takes the words after it, exactly as the CLI itself reads them
      while (e === "claude" && MANY.has(a) && i + 1 < argv.length && !argv[i + 1].startsWith("-")) kept.push(argv[++i]);
    } else if (a.startsWith("-") && !gone.has(name)) dropped.push(name);
  }
  return { kept, dropped };
}

export const cliPath = () => fileURLToPath(new URL(`./cli${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url));
const q = (p: string) => "'" + p.replace(/'/g, "'\\''") + "'";
const self = (...args: string[]) => [q(process.execPath), q(cliPath()), ...args].join(" ");

function userStatusLine(cwd: string): { command: string; padding?: number } | undefined {
  for (const f of [path.join(cwd, ".claude", "settings.local.json"), path.join(cwd, ".claude", "settings.json"), path.join(paths().claudeHome, "settings.json")]) {
    try {
      const s = JSON.parse(fs.readFileSync(f, "utf8")).statusLine;
      if (typeof s?.command === "string" && s.command) return s;
    } catch {}
  }
}

// The user's own notify program, which -c notify would replace. undefined: none. null: one we can't read safely.
export function userNotify(): string[] | undefined | null {
  let text = "";
  try { text = fs.readFileSync(path.join(paths().codexHome, "config.toml"), "utf8"); } catch { return undefined; }
  const top = text.split(/^\s*\[/m)[0]; // top-level keys come before the first [table]
  const m = top.match(/^\s*notify\s*=\s*(\[[\s\S]*?\])\s*(?:#.*)?$/m);
  if (!m) return /^\s*notify\s*=/m.test(top) ? null : undefined;
  try {
    const a = JSON.parse(m[1].replace(/,\s*\]$/, "]"));
    return Array.isArray(a) && a.every((x) => typeof x === "string") ? a : null;
  } catch { return null; }
}

// Settings for this one launch only. Nothing is written to either CLI's own config.
// `reads`: handoff folders Claude may read without asking, since they are outside the project. Codex can read them already.
export function launchWiring(e: Engine, cwd: string, reads: string[] = []): { args: string[]; env: Record<string, string>; warn?: string } {
  if (e === "claude") {
    const user = userStatusLine(cwd);
    const hook = [{ hooks: [{ type: "command", command: self("hook", "claude"), timeout: 10 }] }];
    const settings = { statusLine: { type: "command", command: self("tap"), padding: user?.padding ?? 0 }, hooks: { SessionStart: hook, UserPromptSubmit: hook, Stop: hook, StopFailure: hook }, ...(reads.length ? { permissions: { allow: reads.map((d) => `Read(/${d}/**)`) } } : {}) };
    return { args: ["--settings", JSON.stringify(settings)], env: user ? { TWINJET_USER_STATUSLINE: user.command } : {} };
  }
  const theirs = userNotify();
  if (theirs === null) return { args: [], env: {}, warn: "Your Codex notify setting is in a form Twinjet can't read, so it was left alone. Twinjet won't offer to switch from Codex." };
  return { args: ["-c", `notify=${JSON.stringify([process.execPath, cliPath(), "hook", "codex"])}`], env: theirs?.length ? { TWINJET_USER_NOTIFY: JSON.stringify(theirs) } : {} };
}
