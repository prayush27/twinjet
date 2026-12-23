import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { readLedger, updateLedger } from "../src/ledger.ts";
import { tmp } from "./bin/world.ts";

test("processes writing at the same moment lose nothing, and a leftover lock doesn't block forever", async () => {
  const home = tmp(), root = tmp();
  process.env.TWINJET_HOME = home;
  const mod = path.resolve(import.meta.dirname, "../src/ledger.ts");
  const code = `const { updateLedger } = await import(${JSON.stringify(mod)}); for (let i = 0; i < 25; i++) updateLedger(${JSON.stringify(root)}, (l) => { l.briefed[process.argv[1] + i] = "x"; });`;
  await Promise.all(["a", "b", "c", "d"].map((n) => new Promise((r) => spawn(process.execPath, ["--input-type=module", "-e", code, n], { stdio: "inherit" }).on("exit", r))));
  assert.equal(Object.keys(readLedger(root).briefed).length, 100);
  const dir = path.join(home, "projects");
  assert.deepEqual(fs.readdirSync(dir).filter((n) => !n.endsWith(".json")), []);
  fs.writeFileSync(path.join(dir, fs.readdirSync(dir)[0] + ".lock"), "");
  updateLedger(root, (l) => { l.share.codex = true; });
  assert.equal(readLedger(root).share.codex, true);
});
