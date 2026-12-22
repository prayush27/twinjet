import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { toggleNeverHandoff } from "../src/config.ts";
import { readLedger } from "../src/ledger.ts";
import { claudeSlug } from "../src/project.ts";
import { real } from "../src/util.ts";
import { BIN, NODE_DIR, packIn, tmp, val, world } from "./bin/world.ts";

test("no: the same conversation reopens and the same window never asks again; a full stop asks once more", async () => {
  const w = world();
  const r = await w.go("claude", [{ user: "x", pct: 96 }, { pct: 97, exitAfter: 600, exit: 4 }], "n");
  assert.equal(r.code, 4);
  assert.deepEqual(r.calls.map((c) => c.cmd), ["claude", "claude"]);
  assert.equal(val(r.calls[1], "--resume"), val(r.calls[0], "--session-id"));
  assert.equal(r.text.split("[y/n]").length - 1, 1);
  const w2 = world();
  const f = await w2.go("claude", [{ user: "x", pct: 96 }, { pct: 100, event: "StopFailure" }, { exitAfter: 0 }], "nn");
  assert.equal(f.text.split("[y/n]").length - 1, 2);
});

test("Codex used by hand outside Twinjet: the next Claude is told, quietly, without a prompt", async () => {
  const w = world();
  await w.go("claude", [{ user: "Build", exitAfter: 300 }]);
  const old = Date.now() / 1000 - 600;
  const c = path.join(process.env.TWINJET_CLAUDE_HOME!, "projects", claudeSlug(w.dir));
  for (const f of fs.readdirSync(c)) fs.utimesSync(path.join(c, f), old, old);
  const lf = path.join(process.env.TWINJET_HOME!, "projects"), file = path.join(lf, fs.readdirSync(lf)[0]);
  const l = JSON.parse(fs.readFileSync(file, "utf8")); l.seen.claude.at = old * 1000; fs.writeFileSync(file, JSON.stringify(l));
  const d = path.join(process.env.TWINJET_CODEX_HOME!, "sessions", "x"); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "rollout-1-00000000-0000-4000-8000-000000000000.jsonl"), [{ type: "session_meta", payload: { cwd: w.dir } }, { type: "response_item", timestamp: new Date().toISOString(), payload: { type: "message", role: "user", content: [{ text: "rename it" }] } }].map((x) => JSON.stringify(x)).join("\n"));
  fs.writeFileSync(path.join(w.dir, "b.js"), "by hand\n");
  const r = await w.go("claude", [{ exitAfter: 0 }], "y");
  assert.match(r.calls[0].context!, /background information, not a request/);
  assert.match(r.calls[0].context!, /"rename it"/);
  assert.match(r.calls[0].context!, /changed since you last saw them: b\.js/);
  assert.equal(r.calls[0].argv.some((a) => a.startsWith("[Twinjet]")), false);
});

test("a handoff that can't be written switches nothing", async () => {
  const w = world();
  fs.mkdirSync(path.join(process.env.TWINJET_HOME!, "handoffs"), { recursive: true });
  fs.chmodSync(path.join(process.env.TWINJET_HOME!, "handoffs"), 0o500);
  const r = await w.go("claude", [{ user: "x", pct: 96 }, { exitAfter: 0 }], "y");
  fs.chmodSync(path.join(process.env.TWINJET_HOME!, "handoffs"), 0o700);
  assert.match(r.text, /Nothing was switched/);
  assert.deepEqual(r.calls.map((c) => c.cmd), ["claude", "claude"]);
});
