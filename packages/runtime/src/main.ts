import { startRuntime } from "./server.js";
import { AlreadyRunningError, defaultStateDir } from "./instance.js";

function argValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const stateDir = argValue(args, "--state-dir") ?? defaultStateDir();
  const appHome = argValue(args, "--app-home");
  const idleRaw = argValue(args, "--idle-ms");
  const idleMs = idleRaw !== undefined ? Number(idleRaw) : undefined;
  try {
    const runtime = await startRuntime({
      stateDir,
      ...(appHome ? { appHome } : {}),
      ...(idleMs !== undefined && Number.isFinite(idleMs) ? { idleMs } : {}),
      log: (message) => process.stderr.write(`[chat-in-herdr] ${message}\n`),
    });
    const shutdown = () => {
      void runtime.close().then(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    process.on("beforeExit", () => {
      void runtime.close();
    });
  } catch (error) {
    if (error instanceof AlreadyRunningError) {
      process.exitCode = 3;
      return;
    }
    throw error;
  }
}

main().catch((error) => {
  process.stderr.write(`[chat-in-herdr] ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
