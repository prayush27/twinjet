import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig, setThreshold } from "../src/config.ts";
import { ensureDirs, paths } from "../src/paths.ts";

beforeEach(() => {
  process.env.TWINJET_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "tj-"));
});

test("default threshold is 95", () => assert.equal(loadConfig().threshold, 95));
test("setThreshold persists", () => {
  setThreshold(97);
  assert.equal(loadConfig().threshold, 97);
});
test("setThreshold rejects out of range", () => {
  assert.throws(() => setThreshold(89), RangeError);
  assert.throws(() => setThreshold(100), RangeError);
  assert.throws(() => setThreshold(95.5), RangeError);
});
test("paths follow env", () => {
  assert.equal(paths().runs, path.join(process.env.TWINJET_HOME!, "runs"));
});
test("setThreshold leaves no temp file", () => {
  setThreshold(96);
  assert.deepEqual(fs.readdirSync(process.env.TWINJET_HOME!).filter((f) => f.includes(".tmp-")), []);
});
test("ensureDirs makes private folders and tightens a loose home", () => {
  fs.chmodSync(process.env.TWINJET_HOME!, 0o755);
  ensureDirs();
  for (const d of [paths().home, paths().runs, paths().handoffs, paths().pending]) assert.equal(fs.statSync(d).mode & 0o777, 0o700, d);
});
