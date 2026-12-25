// P0 fixture: a line-oriented JSON echo program run inside a Herdr Core terminal.
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let seq = 0;

process.stdout.write(JSON.stringify({ type: "ready", pid: process.pid }) + "\n");

rl.on("line", (line) => {
  if (line.trim() === "__exit__") {
    process.exit(0);
  }
  seq += 1;
  let received: unknown = line;
  try {
    received = JSON.parse(line);
  } catch {
    // Keep the raw line for malformed-input tests.
  }
  process.stdout.write(JSON.stringify({ type: "echo", seq, received }) + "\n");
});
