// P2 real probe: launch official Agents through Core and run read-only
// handshake + session listing through the adapters in this repository.
import { CoreConnection } from "../../packages/core-client/src/index.js";
import { CodexAdapter, CursorAdapter, PiAdapter, launchAgent, type ProviderId } from "../../packages/providers/src/index.js";

async function probe(conn: CoreConnection, provider: ProviderId, machine: string | null): Promise<Record<string, unknown>> {
  const launched = await launchAgent(conn, {
    provider,
    machine,
    cwd: machine ? "/home/t" : process.cwd(),
    name: `cip-p2-${provider}-${Date.now()}`,
  });
  try {
    if (provider === "codex") {
      const adapter = await CodexAdapter.start({ transport: launched.transport, cwd: process.cwd() });
      const sessions = await adapter.listSessions(3);
      const out = { provider, machine: machine ?? "local", address: launched.address, version: adapter.version, sessions: sessions.length };
      await adapter.close();
      return out;
    }
    if (provider === "pi") {
      const adapter = await PiAdapter.start({ transport: launched.transport, cwd: process.cwd() });
      const out = { provider, machine: "local", address: launched.address, capabilities: adapter.capabilities() };
      await adapter.close();
      return out;
    }
    const adapter = await CursorAdapter.start({ transport: launched.transport, cwd: process.cwd() });
    const sessions = await adapter.listSessions(3);
    const out = { provider, machine: "local", address: launched.address, agent: adapter.agentInfo, sessions: sessions.length };
    await adapter.close();
    return out;
  } catch (error) {
    await launched.process.close().catch(() => {});
    throw error;
  }
}

async function main(): Promise<void> {
  const conn = await CoreConnection.open();
  try {
    const jobs: Array<[ProviderId, string | null]> = [
      ["codex", null],
      ["pi", null],
      ["cursor", null],
    ];
    if (process.argv.includes("--remote")) jobs.push(["codex", process.argv[process.argv.indexOf("--remote") + 1] ?? "ubuntu26"]);
    for (const [provider, machine] of jobs) {
      try {
        console.log(JSON.stringify(await probe(conn, provider, machine)));
      } catch (error) {
        console.log(JSON.stringify({ provider, machine: machine ?? "local", error: error instanceof Error ? error.message : String(error) }));
      }
    }
  } finally {
    conn.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
