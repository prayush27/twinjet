import readline from "node:readline";
import { spawnSync } from "node:child_process";

// Throws away keys typed before the question appeared, so half a message can't answer it.
export async function dropTyped(input: NodeJS.ReadableStream, ms = 150): Promise<void> {
  const tty = input as NodeJS.ReadStream;
  if (!tty.isTTY) return;
  const eat = () => {};
  tty.setRawMode(true); // without this the terminal keeps an unfinished line back until Enter
  tty.on("data", eat);
  tty.resume();
  await new Promise((r) => setTimeout(r, ms));
  tty.pause();
  tty.off("data", eat);
  tty.setRawMode(false);
}

// No default answer: only the listed answers count, anything else re-asks. EOF means no.
export const askYesNo = async (question: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<boolean> =>
  (await ask(question, { y: "y", yes: "y", n: "n", no: "n" }, "n", input, output)) === "y";

export function ask(question: string, answers: Record<string, string>, onEof: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<string> {
  // a child may have left the terminal raw; setRawMode(false) only resets Node's own flag
  if (input === process.stdin && process.stdin.isTTY) spawnSync("stty", ["sane"], { stdio: "inherit" });
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input, output, terminal: false });
    let done = false;
    const finish = (v: string) => {
      if (done) return;
      done = true;
      rl.close();
      input.pause(); // nothing may keep reading keys meant for the next child
      resolve(v);
    };
    rl.on("line", (line) => {
      const a = line.trim().toLowerCase();
      if (Object.hasOwn(answers, a)) finish(answers[a]);
      else output.write(question + " ");
    });
    rl.on("close", () => finish(onEof));
    output.write(question + " ");
  });
}
