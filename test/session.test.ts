import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { askYesNo } from "../src/ask.ts";
import { decideAfterClaude } from "../src/tap.ts";
import { sink } from "./bin/world.ts";

test("askYesNo re-asks until y/yes/n/no", async () => {
  const s = sink();
  const input = new PassThrough();
  input.end("\n\nmaybe\nY\n");
  assert.equal(await askYesNo("Go? [y/n]", input, s.out), true);
  assert.equal(s.text().split("Go? [y/n]").length - 1, 4);
});

test("askYesNo: no is false, EOF is false", async () => {
  const a = new PassThrough();
  a.end("no\n");
  assert.equal(await askYesNo("Go? [y/n]", a, sink().out), false);
  const b = new PassThrough();
  b.end();
  assert.equal(await askYesNo("Go? [y/n]", b, sink().out), false);
});

// ------------------------------------------------------------ decideAfterClaude
const NOW = 1_800_000_000_000;
const run = (five?: number, seven?: number, resetsAt = NOW / 1000 + 600) => ({
  sessionId: "s", cwd: "/p", transcriptPath: "", updatedAt: 0,
  ...(five === undefined ? {} : { fiveHour: { pct: five, resetsAt } }),
  ...(seven === undefined ? {} : { sevenDay: { pct: seven, resetsAt: resetsAt + 1000 } }),
});

test("decideAfterClaude", () => {
  assert.deepEqual(decideAfterClaude(undefined, 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(), 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(94), 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(95), 95, NOW), { kind: "offer-codex", pct: 95, resetsAt: NOW / 1000 + 600, window: "5-hour" });
  assert.deepEqual(decideAfterClaude(run(99, undefined, NOW / 1000 - 1), 95, NOW), { kind: "exit" });
  assert.deepEqual(decideAfterClaude(run(10, 96), 95, NOW), { kind: "offer-codex", pct: 96, resetsAt: NOW / 1000 + 1600, window: "weekly" });
});
