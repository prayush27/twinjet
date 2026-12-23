import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { clashes, install, isInstalled, rcFor, uninstall } from "../src/install.ts";
import { userNotify } from "../src/engines.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tj-inst-"));
const zsh = (home: string) => rcFor({ SHELL: "/bin/zsh", HOME: home })!;

test("install twice leaves one block; uninstall restores the file byte for byte", () => {
  for (const before of ["", "export A=1\n", "export A=1", "a\n\n\nb $& $1\n"]) {
    const rc = zsh(tmp());
    if (before) fs.writeFileSync(rc.file, before, { mode: 0o600 });
    install(rc); install(rc);
    const text = fs.readFileSync(rc.file, "utf8");
    assert.equal(text.split(">>> twinjet >>>").length, 2);
    assert.ok(text.startsWith(before) && isInstalled(rc));
    if (before) assert.equal(fs.statSync(rc.file).mode & 0o777, 0o600);
    assert.equal(uninstall(rc), true);
    assert.equal(fs.readFileSync(rc.file, "utf8"), before);
    assert.equal(uninstall(rc), false);
  }
});

test("lines the user adds after the block survive uninstall, and a linked rc file stays a link", () => {
  const home = tmp(), rc = zsh(home), real = path.join(home, "dotfiles-zshrc");
  fs.writeFileSync(real, "one\n"); fs.symlinkSync(real, rc.file);
  install(rc); fs.appendFileSync(rc.file, "two\n"); uninstall(rc);
  assert.equal(fs.readFileSync(real, "utf8"), "one\ntwo\n");
  assert.ok(fs.lstatSync(rc.file).isSymbolicLink());
});

test("a line added after the block never joins the one before it", () => {
  const rc = zsh(tmp());
  fs.writeFileSync(rc.file, "one"); install(rc); fs.appendFileSync(rc.file, "two\n"); uninstall(rc);
  assert.equal(fs.readFileSync(rc.file, "utf8"), "one\ntwo\n");
});

test("bash on a Mac: uses the startup file that already exists instead of hiding it", { skip: process.platform !== "darwin" }, () => {
  const home = tmp(), rc = () => path.basename(rcFor({ SHELL: "/bin/bash", HOME: home })!.file);
  assert.equal(rc(), ".bash_profile");
  fs.writeFileSync(path.join(home, ".profile"), "x\n");
  assert.equal(rc(), ".profile");
});

test("claude still works after Twinjet itself is gone, and arguments pass through unchanged", () => {
  for (const [shell, sh] of [["/bin/zsh", "zsh"], ["/bin/bash", "bash"]]) {
    if (!fs.existsSync(shell)) continue;
    const home = tmp(), bin = tmp(), rc = rcFor({ SHELL: shell, HOME: home })!;
    install(rc);
    const put = (n: string, tag: string) => fs.writeFileSync(path.join(bin, n), `#!/bin/sh\necho ${tag} "$#" "$@"\n`, { mode: 0o755 });
    put("claude", "REAL");
    const go = () => spawnSync(shell, ["-c", `. '${rc.file}'; claude "a b" '$x'`], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home } }).stdout.trim();
    assert.equal(go(), "REAL 2 a b $x", sh);
    put("twinjet", "TJ");
    assert.equal(go(), "TJ 3 claude a b $x", sh);
  }
});

test("an existing alias is reported; unknown shells are refused", () => {
  const rc = zsh(tmp());
  fs.writeFileSync(rc.file, "alias claude='claude --model x'\n");
  assert.deepEqual(clashes(rc), ["claude"]);
  assert.equal(rcFor({ SHELL: "/bin/tcsh" }), undefined);
});

test("the user's Codex notify is read, or left alone when unreadable", () => {
  const home = process.env.TWINJET_CODEX_HOME = tmp(), put = (t: string) => fs.writeFileSync(path.join(home, "config.toml"), t);
  assert.equal(userNotify(), undefined);
  put('notify = [\n  "/a b/x",\n  "end",\n]\nmodel = "m"\n[t]\nnotify = ["no"]\n');
  assert.deepEqual(userNotify(), ["/a b/x", "end"]);
  put("notify = ['single']\n"); assert.equal(userNotify(), null);
  put('[tui]\nnotify = ["x"]\n'); assert.equal(userNotify(), undefined);
});
