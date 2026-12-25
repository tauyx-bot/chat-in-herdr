import { randomBytes } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "../../protocol/src/index.js";

export const RUNTIME_FILE = "runtime.json";
export const LOCK_FILE = "runtime.lock";
export const LOG_DIR = "logs";

export interface InstanceRecord {
  pid: number;
  /** Newline-delimited JSON over loopback TCP (see peers.ts). */
  tcpPort: number;
  token: string;
  protocol: number;
  epoch: string;
  runtimeId: string;
  startedAt: number;
  stateDir: string;
  buildId: string;
  version: string;
}

export class AlreadyRunningError extends Error {
  readonly pid: number | null;
  constructor(pid: number | null) {
    super(pid === null ? "chat-in-herdr runtime is already running" : `chat-in-herdr runtime is already running (pid ${pid})`);
    this.name = "AlreadyRunningError";
    this.pid = pid;
  }
}

export function defaultStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CHAT_IN_HERDR_HOME || join(homedir(), ".config", "chat-in-herdr");
}

export function runtimePath(stateDir: string): string {
  return join(stateDir, RUNTIME_FILE);
}

export function lockPath(stateDir: string): string {
  return join(stateDir, LOCK_FILE);
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export async function ensureStateDir(stateDir: string): Promise<void> {
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(join(stateDir, LOG_DIR), { recursive: true, mode: 0o700 }).catch(() => {});
}

export async function readInstanceRecord(stateDir: string): Promise<InstanceRecord | null> {
  try {
    const raw = await fs.readFile(runtimePath(stateDir), "utf8");
    const value = JSON.parse(raw) as Partial<InstanceRecord>;
    if (
      typeof value.pid !== "number" ||
      typeof value.tcpPort !== "number" ||
      typeof value.token !== "string" ||
      typeof value.protocol !== "number"
    ) {
      return null;
    }
    return value as InstanceRecord;
  } catch {
    return null;
  }
}

async function unlinkIfExists(path: string): Promise<void> {
  try {
    await fs.unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export interface InstanceLock {
  release(): Promise<void>;
}

export async function acquireInstanceLock(stateDir: string, pid = process.pid): Promise<InstanceLock> {
  await ensureStateDir(stateDir);
  const path = lockPath(stateDir);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await fs.open(path, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({ pid, startedAt: Date.now(), token: randomBytes(8).toString("hex") }) + "\n",
          "utf8",
        );
      } finally {
        await handle.close();
      }
      return {
        release: async () => {
          try {
            const raw = await fs.readFile(path, "utf8");
            const holder = JSON.parse(raw) as { pid?: number };
            if (holder.pid === pid) await unlinkIfExists(path);
          } catch {
            // A missing lock is already released.
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let holderPid: number | null = null;
      try {
        const raw = await fs.readFile(path, "utf8");
        holderPid = (JSON.parse(raw) as { pid?: number }).pid ?? null;
      } catch {
        holderPid = null;
      }
      if (holderPid !== null && isProcessAlive(holderPid)) {
        throw new AlreadyRunningError(holderPid);
      }
      // Stale lock: remove and retry once.
      await unlinkIfExists(path);
    }
  }
  throw new AlreadyRunningError(null);
}

export async function writeInstanceRecord(stateDir: string, record: InstanceRecord): Promise<void> {
  const path = runtimePath(stateDir);
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await fs.writeFile(temp, JSON.stringify(record, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    await fs.rename(temp, path);
  } catch {
    // Windows cannot rename onto an existing file in every case.
    await unlinkIfExists(path).catch(() => {});
    await fs.rename(temp, path);
  }
}

export async function removeInstanceRecordIfOwned(stateDir: string, pid: number): Promise<void> {
  const record = await readInstanceRecord(stateDir);
  if (record && record.pid === pid) {
    await unlinkIfExists(runtimePath(stateDir)).catch(() => {});
  }
}

export function newInstanceRecord(
  tcpPort: number,
  token: string,
  runtimeId: string,
  epoch: string,
  stateDir: string,
  buildId: string,
  version: string,
): InstanceRecord {
  return {
    pid: process.pid,
    tcpPort,
    token,
    protocol: PROTOCOL_VERSION,
    epoch,
    runtimeId,
    startedAt: Date.now(),
    stateDir,
    buildId,
    version,
  };
}
