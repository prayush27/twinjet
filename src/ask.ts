import readline from "node:readline";

// No default answer: only y/yes/n/no count; anything else re-asks. EOF means no.
export function askYesNo(question: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<boolean> {
  const tty = input as NodeJS.ReadStream;
  if (tty.isTTY) tty.setRawMode(false); // a child may have left the terminal raw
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
