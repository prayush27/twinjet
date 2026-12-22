import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { toggleNeverHandoff } from "../src/config.ts";
import { readLedger } from "../src/ledger.ts";
import { claudeSlug } from "../src/project.ts";
import { real } from "../src/util.ts";
import { BIN, NODE_DIR, packIn, tmp, val, world } from "./bin/world.ts";

test("round trip: Claude -> Codex -> the same Claude conversation, told exactly what changed", async () => {
  const w = world();
  const r = await w.go("claude", [
    { user: "Build the shop", edit: ["a.js", "claude\n"], pct: 96, say: "Half done" },
    { user: "use blue", edit: ["b.js", "codex\n"], exitAfter: 300 },
  ], "y");
  assert.equal(r.code, 0);
  assert.deepEqual(r.calls.map((c) => c.cmd), ["claude", "codex"]);
  const id = val(r.calls[0], "--session-id");
  const there = r.calls[1].argv.at(-1)!;
  assert.match(there, /^\[Twinjet\] You are taking over .*hit its usage limit.*shared with OpenAI.*PROJECT\.md/);
  assert.match(packIn(there), /Build the shop/);
  assert.match(r.text, /run claude here/);

  const back = await w.go("claude", [{ user: "thanks", exitAfter: 0 }], "y");
  assert.match(back.text, /Go back to your Claude Code conversation about shop/);
  assert.equal(val(back.calls[0], "--resume"), id);
  const md = packIn(back.calls[0].argv.at(-1)!);
  const away = md.split("## While you were away")[1].split("\n## ")[0];
  assert.match(away, /edited by Codex: `b\.js`/);
  assert.doesNotMatch(away, /a\.js/); // Claude's own uncommitted edit is not news to Claude
  assert.match(md, /"use blue"/);
  assert.equal(readLedger(w.dir).home, undefined);
  const again = await w.go("claude", [{ exitAfter: 0 }]);
  assert.equal(again.left, ""); assert.doesNotMatch(again.text, /\[y\/n\]/); // up to date: silent
});

test("the second switch to Codex resumes its old conversation", async () => {
  const w = world();
  await w.go("claude", [{ user: "Build", pct: 96, resetIn: 6 }, { user: "ok", wait: 6000 }, { user: "more", pct: 96 }, { user: "k", exitAfter: 0 }], "yyy").then((r) => {
    assert.deepEqual(r.calls.map((c) => c.cmd), ["claude", "codex", "claude", "codex"]);
    assert.ok(r.calls[3].argv.includes("resume"));
    assert.match(packIn(r.calls[3].argv.at(-1)!), /While you were away/);
    assert.doesNotMatch(r.calls[3].argv.at(-1)!, /PROJECT\.md/); // it already read that
  });
});

test("stays out of the way: quits, background tasks, never-handoff, missing engine, print mode, both limits full", async () => {
  let w = world();
  let r = await w.go("claude", [{ exitAfter: 0, exit: 3 }]);
  assert.equal(r.code, 3); assert.doesNotMatch(r.text, /\[y\/n\]/);
  r = await w.go("claude", [{ user: "x", pct: 96, background: true, exitAfter: 600 }]);
  assert.doesNotMatch(r.text, /\[y\/n\]/);
  const only = tmp(); fs.copyFileSync(path.join(BIN, "claude"), path.join(only, "claude")); fs.chmodSync(path.join(only, "claude"), 0o755); fs.copyFileSync(path.join(BIN, "fake.mjs"), path.join(only, "fake.mjs")); fs.copyFileSync(path.join(BIN, "package.json"), path.join(only, "package.json"));
  r = await w.go("claude", [{ user: "x", pct: 96, exitAfter: 600 }], "", { path: `${only}:${NODE_DIR}:/usr/bin:/bin` });
  assert.equal(r.code, 0); assert.doesNotMatch(r.text, /\[y\/n\]/);
  toggleNeverHandoff(w.root); // covers folders inside it
  r = await w.go("claude", [{ exitAfter: 0 }]);
  assert.deepEqual(r.calls[0].argv, []);
  w = world();
  r = await w.go("claude", [{ exitAfter: 0 }], "", { argv: ["-p", "hi"] });
  assert.deepEqual(r.calls[0].argv, ["-p", "hi"]);
  await w.go("codex", [{ user: "x", pct: 100, exitAfter: 0 }]);
  r = await w.go("claude", [{ user: "x", pct: 96, exitAfter: 600 }], "n");
  assert.doesNotMatch(r.text, /Continue in/);
});
