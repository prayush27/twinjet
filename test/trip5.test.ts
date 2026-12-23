import { test } from "node:test";
import assert from "node:assert/strict";
import { readLedger } from "../src/ledger.ts";
import { packIn, val, world } from "./bin/world.ts";

test("Codex runs out before Claude has reset: still a return, with the original goal", async () => {
  const w = world();
  const r = await w.go("claude", [{ user: "Build the shop", pct: 96 }, { pct: 97 }, { exitAfter: 0 }], "yy");
  assert.deepEqual(r.calls.map((c) => c.cmd), ["claude", "codex", "claude"]);
  assert.equal(val(r.calls[2], "--resume"), val(r.calls[0], "--session-id"));
  const prompt = r.calls[2].argv.at(-1)!;
  assert.match(prompt, /Welcome back/);
  assert.match(packIn(prompt), /Build the shop/);
  assert.equal(readLedger(w.dir).home, undefined);
});

test("both windows over the line: one no covers both; a later full stop still asks", async () => {
  const r = await world().go("claude", [{ user: "x", pct: 96, week: 97 }, { user: "y", pct: 97, week: 98 , exitAfter: 700 }], "n");
  assert.equal(r.text.split("[y/n]").length - 1, 1);
  const f = await world().go("claude", [{ user: "x", pct: 96, week: 97 }, { user: "y", pct: 100, week: 98 }, { exitAfter: 0 }], "nn");
  assert.equal(f.text.split("[y/n]").length - 1, 2);
});

test("the question names the project it is about to share", async () => {
  const r = await world().go("claude", [{ user: "x", pct: 96 }, { exitAfter: 0 }], "n");
  assert.match(r.text, /shares your work on shop with OpenAI/);
});

test("Claude may read this handoff without asking, and nothing else is opened up", async () => {
  const w = world();
  await w.go("claude", [{ user: "Build", pct: 96 }, { user: "k", exitAfter: 300 }], "y");
  const r = await w.go("claude", [{ exitAfter: 0 }], "y");
  const allow = JSON.parse(val(r.calls[0], "--settings")).permissions.allow;
  const dir = r.calls[0].argv.at(-1)!.match(/(\/\S+)\/HANDOFF\.md/)![1];
  assert.equal(allow[0], `Read(/${dir}/**)`);
  assert.ok(allow.length === 2 && allow.every((x: string) => x.startsWith("Read(//") && x.includes("/handoffs/shop-")));
  const plain = await world().go("claude", [{ exitAfter: 0 }]);
  assert.equal(JSON.parse(val(plain.calls[0], "--settings")).permissions, undefined);
});

test("Codex naming the conversation in the background is not the end of its reply", async () => {
  const w = world();
  // Claude has already reset, so a wrongly counted turn would ask to go back right away
  const r = await w.go("claude", [{ user: "Build", pct: 96, resetIn: 2 }, { user: "go", wait: 2000, titleGap: 3000, edit: ["b.js", "codex\n"] }, { exitAfter: 0 }], "yy");
  assert.deepEqual(r.calls.map((c) => c.cmd), ["claude", "codex", "claude"]);
  assert.match(packIn(r.calls[2].argv.at(-1)!), /edited by Codex: `b\.js`/);
});
