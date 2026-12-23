import { test } from "node:test";
import assert from "node:assert/strict";
import { restoreTerminal } from "../src/terminal.ts";

test("clears Claude's goodbye lines before a question, and leaves Codex's last lines alone", () => {
  const sent = (engine: "claude" | "codex", isTTY = true) => {
    let s = "";
    restoreTerminal({ isTTY, write: (x: string) => { s += x; return true; } } as unknown as NodeJS.WritableStream, engine);
    return s;
  };
  assert.ok(sent("claude").endsWith("\x1b[3A\r\x1b[J"));
  assert.ok(sent("codex").endsWith("\r\n\x1b[J"));
  assert.equal(sent("claude", false), "");
});
