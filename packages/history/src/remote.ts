import type { CoreConnection } from "../../core-client/src/index.js";
import type { ProviderId } from "../../providers/src/types.js";
import { projectFromCwd } from "./local.js";
import type { HistorySession } from "./types.js";

const REMOTE_CODEX_SCRIPT = `
import sqlite3, os, json
home = os.path.expanduser('~')
p = os.path.join(home, '.codex', 'state_5.sqlite')
rows = []
try:
    db = sqlite3.connect('file:' + p + '?mode=ro', uri=True)
    cols = [r[1] for r in db.execute('pragma table_info(threads)')]
    if 'id' in cols and 'updated_at' in cols:
        fields = ['id', 'updated_at']
        for c in ['title','name','cwd','updated_at_ms','rollout_path','archived','is_pinned','first_user_message','preview']:
            if c in cols: fields.append(c)
        for row in db.execute('select ' + ','.join(fields) + ' from threads'):
            rows.append(dict(zip(fields, row)))
    db.close()
except Exception as e:
    print(json.dumps({'error': str(e)}))
    raise SystemExit(0)
print(json.dumps({'home': home, 'rows': rows}))
`;

export async function readRemoteCodexHistory(conn: CoreConnection, machine: string): Promise<HistorySession[]> {
  const result = await conn.request<any>(
    "machine.exec",
    { on: machine, argv: ["python3", "-c", REMOTE_CODEX_SCRIPT], timeout: 25 },
    35_000,
  );
  if (result?.code !== 0) {
    const stderr = result?.stderr ? Buffer.from(result.stderr, "base64").toString("utf8") : "";
    throw new Error(stderr.trim() || `remote history read failed (exit ${result?.code})`);
  }
  const stdout = Buffer.from(result.stdout ?? "", "base64").toString("utf8");
  const payload = JSON.parse(stdout) as { error?: string; home?: string; rows?: any[] };
  if (payload.error) throw new Error(payload.error);
  const home = payload.home ?? "/";
  const out: HistorySession[] = [];
  for (const row of payload.rows ?? []) {
    if (row.archived) continue;
    if (String(row.rollout_path ?? "").replace(/\\/g, "/").includes("/archived_sessions/")) continue;
    const cwd = typeof row.cwd === "string" && row.cwd ? row.cwd : null;
    const project = projectFromCwd(cwd, home);
    out.push({
      id: String(row.id),
      provider: "codex",
      title: String(row.title || row.name || row.first_user_message || row.preview || row.id).replace(/\s+/g, " ").trim().slice(0, 180),
      cwd,
      updatedAt: Number(row.updated_at_ms ?? (row.updated_at ? row.updated_at * 1000 : 0)),
      pinned: Boolean(row.is_pinned),
      projectKey: project.projectKey,
      projectName: project.projectName,
      projectRank: 100000,
      threadRank: null,
      path: typeof row.rollout_path === "string" ? row.rollout_path : undefined,
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listMachines(conn: CoreConnection): Promise<Array<{ name: string; label: string; state?: string }>> {
  const result = await conn.request<any>("machine.list", {}, 15_000);
  const rows: any[] = Array.isArray(result?.machines) ? result.machines : [];
  return [
    { name: "local", label: "本机", state: "connected" },
    ...rows
      .filter((row) => row && row.name && !row.temporary)
      .map((row) => ({ name: String(row.name), label: String(row.name), ...(row.state ? { state: String(row.state) } : {}) })),
  ];
}
