import type { CoreConnection } from "../../core-client/src/index.js";
import type { ProviderId } from "../../providers/src/types.js";
import { projectFromCwd } from "./local.js";
import type { HistorySession } from "./types.js";
import type { PreviewItem } from "./preview.js";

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

const REMOTE_PREVIEW_SCRIPT = `
import json, os, sys
path = sys.argv[1]
limit = int(sys.argv[2])
items = []
try:
    size = os.path.getsize(path)
    start = max(0, size - 4 * 1024 * 1024)
    with open(path, 'rb') as f:
        f.seek(start)
        data = f.read()
    text = data.decode('utf-8', 'replace')
    if start > 0 and '\\n' in text:
        text = text.split('\\n', 1)[1]
    def blocks_text(content):
        if isinstance(content, str):
            return content
        if not isinstance(content, list):
            return ''
        parts = []
        for block in content:
            if isinstance(block, dict) and isinstance(block.get('text'), str):
                parts.append(block['text'])
        return '\\n'.join(parts).strip()
    for line in text.split('\\n'):
        if not line.strip():
            continue
        try:
            rec = json.loads(line)
        except Exception:
            continue
        if rec.get('type') != 'response_item':
            continue
        p = rec.get('payload') or {}
        t = p.get('type')
        if t == 'message' and p.get('role') in ('user','assistant'):
            value = blocks_text(p.get('content'))[:16000]
            if value:
                items.append({'id': str(p.get('id') or ('m' + str(len(items)))), 'kind': p.get('role'), 'text': value})
        elif t == 'reasoning':
            value = blocks_text(p.get('summary'))[:16000]
            if value:
                items.append({'id': str(p.get('id') or ('r' + str(len(items)))), 'kind': 'thinking', 'text': value})
        elif t in ('function_call','custom_tool_call'):
            items.append({'id': str(p.get('call_id') or p.get('id') or ('t' + str(len(items)))), 'kind': 'tool', 'name': str(p.get('name') or 'tool'), 'text': str(p.get('arguments') or p.get('input') or '')[:16000], 'status': 'completed'})
except Exception as e:
    print(json.dumps({'error': str(e)}))
    raise SystemExit(0)
print(json.dumps({'items': items[-limit:]}))
`;

export async function readRemoteCodexPreview(
  conn: CoreConnection,
  machine: string,
  path: string,
  limit = 120,
): Promise<PreviewItem[]> {
  const result = await conn.request<any>(
    "machine.exec",
    { on: machine, argv: ["python3", "-c", REMOTE_PREVIEW_SCRIPT, path, String(limit)], timeout: 25 },
    35_000,
  );
  if (result?.code !== 0) throw new Error("remote preview read failed");
  const stdout = Buffer.from(result.stdout ?? "", "base64").toString("utf8");
  const payload = JSON.parse(stdout) as { error?: string; items?: PreviewItem[] };
  if (payload.error) throw new Error(payload.error);
  return Array.isArray(payload.items) ? payload.items : [];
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
