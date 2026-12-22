import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { toggleNeverHandoff } from "../src/config.ts";
import { readLedger } from "../src/ledger.ts";
import { claudeSlug } from "../src/project.ts";
import { real } from "../src/util.ts";
import { BIN, NODE_DIR, packIn, tmp, val, world } from "./bin/world.ts";

test("Codex first: at its limit it offers Claude, with no OpenAI line", async () => {
  const w = world();
  const r = await w.go("codex", [{ user: "Build", edit: ["a.js", "x\n"], pct: 97 }, { exitAfter: 0 }], "y");
  assert.deepEqual(r.calls.map((c) => c.cmd), ["codex", "claude"]);
  assert.match(r.calls[1].argv.at(-1)!, /^\[Twinjet\] You are taking over a coding task from Codex/);
  assert.doesNotMatch(r.calls[1].argv.at(-1)!, /OpenAI/);
});

test("Claude started above the project: the handoff is about the project, and Claude reopens where it was", async () => {
  const w = world();
  process.chdir(w.root);
  const r = await w.go("claude", [{ user: "Fix the shop", edit: ["shop/a.js", "c\n"], pct: 96, resetIn: 6 }, { user: "ok", wait: 6000 }, { exitAfter: 0 }], "yy");
  assert.deepEqual(r.calls.map((c) => real(c.cwd)), [w.root, w.dir, w.root]);
  assert.equal(val(r.calls[2], "--resume"), val(r.calls[0], "--session-id"));
});

test("a long, cold conversation: shows its size and lets the user start fresh", async () => {
  const w = world();
  await w.go("claude", [{ user: "Build", pct: 96, tokens: 180000 }, { user: "ok", exitAfter: 300 }], "y");
  const lf = path.join(process.env.TWINJET_HOME!, "projects"), file = path.join(lf, fs.readdirSync(lf)[0]);
  const l = JSON.parse(fs.readFileSync(file, "utf8")); l.seen.claude.at -= 2 * 3600e3; fs.writeFileSync(file, JSON.stringify(l));
  const r = await w.go("claude", [{ exitAfter: 0 }], "y2");
  assert.match(r.text, /re-reads about 180k tokens/);
  assert.ok(r.calls[0].argv.includes("--session-id"));
  assert.match(r.calls[0].argv.at(-1)!, /This is a new conversation, so also read \S+-claude-to-codex\/HANDOFF\.md/);
});
