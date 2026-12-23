// `twinjet install`: lets people keep typing claude and codex. One marked block in the shell's startup file, nothing else.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const OPEN = "# >>> twinjet >>>", CLOSE = "# <<< twinjet <<<";
const BLOCK = new RegExp(`\\n?${OPEN}\\n[\\s\\S]*?${CLOSE}\\n?`);
// Each one falls back to the real CLI, so removing Twinjet can never break claude or codex.
const posix = [OPEN, "# Remove with: twinjet uninstall", ...["claude", "codex"].map((c) =>
  `function ${c} { if command -v twinjet >/dev/null 2>&1; then twinjet ${c} "$@"; else command ${c} "$@"; fi; }`), CLOSE].join("\n");
const fish = [OPEN, "# Remove with: twinjet uninstall", ...["claude", "codex"].map((c) =>
  `function ${c}; if command -q twinjet; twinjet ${c} $argv; else; command ${c} $argv; end; end`), CLOSE].join("\n");

export type Rc = { file: string; block: string };
const home = (env: NodeJS.ProcessEnv) => env.HOME || os.homedir();
// On a Mac, bash reads only the first of these that exists, so creating a new one could hide the user's own.
function bashFile(h: string): string {
  const names = process.platform === "darwin" ? [".bash_profile", ".bash_login", ".profile"] : [".bashrc"];
  return path.join(h, names.find((n) => fs.existsSync(path.join(h, n))) ?? names[0]);
}
export function rcFor(env: NodeJS.ProcessEnv): Rc | undefined {
  const sh = path.basename(env.SHELL ?? "");
  if (sh === "zsh") return { file: path.join(env.ZDOTDIR || home(env), ".zshrc"), block: posix };
  if (sh === "bash") return { file: bashFile(home(env)), block: posix };
  if (sh === "fish") return { file: path.join(env.XDG_CONFIG_HOME || path.join(home(env), ".config"), "fish", "config.fish"), block: fish };
}
// latin1 keeps every byte as it was, whatever the file's encoding
const read = (f: string) => { try { return fs.readFileSync(f, "latin1"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return ""; throw e; } };
export const isInstalled = (rc: Rc) => BLOCK.test(read(rc.file));

// Writes through a link (dotfiles repos link their rc files) and keeps the file's permissions.
function save(file: string, text: string): void {
  let target = file;
  try { target = fs.realpathSync(file); } catch {}
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.twinjet-${process.pid}`;
  let mode = 0o644;
  try { mode = fs.statSync(target).mode & 0o777; } catch {}
  fs.writeFileSync(tmp, text, { mode, encoding: "latin1" });
  fs.renameSync(tmp, target);
}
export function install(rc: Rc): void {
  const text = read(rc.file);
  const own = "\n" + rc.block + "\n";
  save(rc.file, BLOCK.test(text) ? text.replace(BLOCK, () => own) : text + own);
}
export function uninstall(rc: Rc): boolean {
  const text = read(rc.file);
  if (!BLOCK.test(text)) return false;
  // lines added after the block must not join the line before it
  save(rc.file, text.replace(BLOCK, (m, at: number) => (at > 0 && text[at - 1] !== "\n" && at + m.length < text.length ? "\n" : "")));
  return true;
}
// An alias wins over a function, so an existing one would hide Twinjet.
export const clashes = (rc: Rc) => ["claude", "codex"].filter((c) => new RegExp(`^\\s*alias\\s+${c}[=\\s]`, "m").test(read(rc.file)));
