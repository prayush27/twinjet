import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { toggleNeverHandoff } from "../src/config.ts";
import { readLedger } from "../src/ledger.ts";
import { claudeSlug } from "../src/project.ts";
import { real } from "../src/util.ts";
import { BIN, NODE_DIR, packIn, tmp, val, world } from "./bin/world.ts";

test("the reset passes while Codex works: asks to go back in place, and names files Claude remembers wrongly", async () => {
  const w = world();
  const r = await w.go("claude", [
    { user: "Build", edit: ["a.js", "claude\n"], pct: 97, resetIn: 6 },
    { user: "go on", edit: ["a.js", "codex\n"], pct: 5, wait: 6000 },
    { exitAfter: 0 },
  ], "yy");
  assert.deepEqual(r.calls.map((c) => c.cmd), ["claude", "codex", "claude"]);
  assert.match(r.text, /limit has reset\. Switch back/);
  assert.equal(val(r.calls[2], "--resume"), val(r.calls[0], "--session-id"));
  assert.match(packIn(r.calls[2].argv.at(-1)!), /out of date\. Read them again before you edit them:\*\* `a\.js`/);
});

test("existing project, first time in Codex: asks once, then hands over notes and past sessions", async () => {
  const w = world();
  const p = path.join(process.env.TWINJET_CLAUDE_HOME!, "projects", claudeSlug(w.dir));
  fs.mkdirSync(path.join(p, "memory"), { recursive: true });
  fs.writeFileSync(path.join(p, "memory", "prices.md"), "Prices are integer cents.");
  const old = (name: string, text: string) => fs.writeFileSync(path.join(p, name), JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:00Z", turnOrigin: "human", message: { content: text } }) + "\n");
  old("old.jsonl", "Set up the cart. Never use floats for money."); fs.utimesSync(path.join(p, "old.jsonl"), Date.now() / 1000 - 9000, Date.now() / 1000 - 9000); old("new.jsonl", "Now taxes");
  const r = await w.go("codex", [{ exitAfter: 0 }], "y");
  assert.match(r.text, /Codex is new to shop\. Claude Code knows it from 2 sessions and 1 saved note/);
  const prompt = r.calls[0].argv.at(-1)!;
  assert.match(prompt, /then wait for me/);
  const brief = fs.readFileSync(prompt.match(/(\/\S+\/PROJECT\.md)/)![1], "utf8");
  assert.match(brief, /integer cents/); assert.match(brief, /Set up the cart/); assert.match(brief, /already made[\s\S]*Never use floats/);
  const w2 = world();
  fs.mkdirSync(path.join(process.env.TWINJET_CLAUDE_HOME!, "projects", claudeSlug(w2.dir)), { recursive: true });
  fs.writeFileSync(path.join(process.env.TWINJET_CLAUDE_HOME!, "projects", claudeSlug(w2.dir), "old.jsonl"), JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:00Z", turnOrigin: "human", message: { content: "Secret plan" } }) + "\n");
  assert.deepEqual((await w2.go("codex", [{ exitAfter: 0, turns: 0 }], "n")).calls[0].argv.length, 2); // only Twinjet's own -c notify
  assert.doesNotMatch((await w2.go("codex", [{ exitAfter: 0, turns: 0 }])).text, /\[y\/n\]/); // no is remembered
});

test("twinjet switch moves the newest session, and a vanished old conversation falls back to a new one", async () => {
  const w = world();
  await w.go("claude", [{ user: "Build", edit: ["a.js", "c\n"], exitAfter: 200 }]);
  const r = await w.go("codex", [{ user: "hi", exitAfter: 200 }], "y", { start: "switch" });
  assert.match(r.calls[0].argv.at(-1)!, /because the user chose to switch/);
  const b = await w.go("claude", [{ turns: 0, exitAfter: 0, exit: 1 }, { user: "k", exitAfter: 0 }], "y", { start: "switch" });
  assert.ok(b.calls[0].argv.includes("--resume"));
  assert.ok(b.calls[1].argv.includes("--session-id"));
  assert.equal(b.code, 0);
});
