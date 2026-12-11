import readline from "node:readline";
import { spawnSync } from "node:child_process";

// No default answer: only y/yes/n/no count; anything else re-asks. EOF means no.
export function askYesNo(question: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<boolean> {
  // a child may have left the terminal raw; setRawMode(false) only resets Node's own flag
  if (input === process.stdin && process.stdin.isTTY) spawnSync("stty", ["sane"], { stdio: "inherit" });
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output, terminal: false });
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      rl.close();
      input.pause(); // nothing may keep reading keys meant for the next child
      resolve(v);
    };
    rl.on("line", (line) => {
      const a = line.trim().toLowerCase();
      if (a === "y" || a === "yes") finish(true);
      else if (a === "n" || a === "no") finish(false);
      else output.write(question + " ");
    });
    rl.on("close", () => finish(false));
    output.write(question + " ");
  });
}
