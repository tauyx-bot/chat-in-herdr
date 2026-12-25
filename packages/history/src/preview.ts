import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HistorySession } from "./types.js";

export type PreviewKind = "user" | "assistant" | "thinking" | "tool" | "notice";

export interface PreviewItem {
  id: string;
  kind: PreviewKind;
  text: string;
  name?: string;
  status?: string;
  category?: string;
  detail?: string;
  exitCode?: number;
  durationMs?: number;
  output?: string;
  time?: number;
}

function toolCategory(name: string): string {
  const n = name.toLowerCase();
  if (/bash|shell|exec|command|terminal|powershell|cmd\b/.test(n)) return "command";
  if (/edit|write|patch|apply|create_file|replace|insert|delete_file/.test(n)) return "edit";
  if (/read|view|open_file|cat\b|get_file/.test(n)) return "read";
  if (/grep|search|find|glob|list_dir/.test(n)) return "search";
  if (/web|fetch|http|browse/.test(n)) return "web";
  return "unknown";
}

function toolDetail(args: unknown): string {
  let value: any = args;
  if (typeof args === "string") {
    try {
      value = JSON.parse(args);
    } catch {
      return String(args).replace(/\s+/g, " ").trim().slice(0, 160);
    }
  }
  if (!value || typeof value !== "object") return "";
  const pick = value.command ?? value.cmd ?? value.path ?? value.file_path ?? value.file ?? value.query ?? value.pattern;
  if (typeof pick === "string") return pick.replace(/\s+/g, " ").trim().slice(0, 160);
  if (Array.isArray(pick)) return pick.map(String).join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
  return "";
}

const MAX_TEXT = 16_000;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const clip = (value: string): string => (value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) + "…" : value);

/** Read only the tail of a large session file so preview never blocks on a 36 MB rollout. */
function readTail(path: string, maxBytes = MAX_PREVIEW_BYTES): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    const read = readSync(fd, buffer, 0, buffer.length, start);
    let text = buffer.subarray(0, read).toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl >= 0) text = text.slice(nl + 1);
    }
    return text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

function blocksText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const value = block as any;
    if (typeof value.text === "string") parts.push(value.text);
    else if (typeof value.content === "string") parts.push(value.content);
  }
  return parts.join("\n").trim();
}

/** Read one Codex rollout read-only. Returns at most `limit` recent timeline items. */
function parseCodexText(text: string): PreviewItem[] {
  const items: PreviewItem[] = [];
  for (const line of text.split("\n")) {
    // Tool outputs are most of a rollout's bytes and are never shown: skip them unparsed.
    if (!line.includes('"response_item"') || line.includes('"type":"function_call_output"') || line.includes('"type":"custom_tool_call_output"')) continue;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record.type !== "response_item") continue;
    const payload = record.payload ?? {};
    const time = Date.parse(String(record.timestamp ?? "")) || undefined;
    const at = time ? { time } : {};
    if (payload.type === "message" && (payload.role === "user" || payload.role === "assistant")) {
      const value = clip(blocksText(payload.content));
      if (value) items.push({ id: String(payload.id ?? `m${items.length}`), kind: payload.role, text: value, ...at });
    } else if (payload.type === "reasoning") {
      const summary = blocksText(payload.summary);
      if (summary) items.push({ id: String(payload.id ?? `r${items.length}`), kind: "thinking", text: clip(summary), ...at });
    } else if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const name = String(payload.name ?? "tool");
      const args = payload.arguments ?? payload.input ?? "";
      items.push({
        id: String(payload.call_id ?? payload.id ?? `t${items.length}`),
        kind: "tool",
        name,
        category: toolCategory(name),
        detail: toolDetail(args),
        text: clip(String(args)),
        status: "completed",
        ...at,
      });
    }
  }
  return items;
}

export function previewCodex(session: HistorySession, limit = 120): PreviewItem[] {
  if (!session.path || !existsSync(session.path)) return [];
  return parseCodexText(readTail(session.path)).slice(-limit);
}

/** Every item in the tail window: the paging source for "load older". */
export function previewCodexAll(session: HistorySession): PreviewItem[] {
  if (!session.path || !existsSync(session.path)) return [];
  return parseCodexText(readTail(session.path));
}

function parsePiText(text: string): PreviewItem[] {
  const items: PreviewItem[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let entry: any;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.type !== "message" || !entry.message) continue;
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant") continue;
    const time = Date.parse(String(entry.timestamp ?? "")) || undefined;
    const at = time ? { time } : {};
    const content = entry.message.content;
    if (Array.isArray(content)) {
      for (const [index, block] of content.entries()) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "text" && typeof block.text === "string") {
          items.push({ id: `${role}-${items.length}-${index}`, kind: role, text: clip(block.text), ...at });
        } else if (block.type === "thinking" && typeof block.thinking === "string") {
          items.push({ id: `${role}-${items.length}-${index}`, kind: "thinking", text: clip(block.thinking), ...at });
        } else if (block.type === "toolCall") {
          const name = String(block.name ?? "tool");
          items.push({
            id: `${role}-${items.length}-${index}`,
            kind: "tool",
            name,
            category: toolCategory(name),
            detail: toolDetail(block.arguments),
            text: clip(JSON.stringify(block.arguments ?? {})),
            status: "completed",
            ...at,
          });
        } else if (block.type === "toolResult") {
          items.push({
            id: `${role}-${items.length}-${index}`,
            kind: "tool",
            name: String(block.toolName ?? "tool"),
            text: clip(blocksText(block.result ?? block.content ?? "")),
            status: "completed",
          });
        }
      }
    } else {
      const value = clip(blocksText(content));
      if (value) items.push({ id: `${role}-${items.length}`, kind: role, text: value });
    }
  }
  return items;
}

export function previewPi(session: HistorySession, limit = 120): PreviewItem[] {
  if (!session.path || !existsSync(session.path)) return [];
  return parsePiText(readTail(session.path, 2 * 1024 * 1024)).slice(-limit);
}

/** Every item in the tail window: the paging source for "load older". */
export function previewPiAll(session: HistorySession): PreviewItem[] {
  if (!session.path || !existsSync(session.path)) return [];
  return parsePiText(readTail(session.path, 2 * 1024 * 1024));
}

/**
 * Cursor ACP stores message blobs in `store.db` (blobs/meta tables). Only JSON
 * blobs with a role and content are previewable; binary/opaque records are
 * intentionally skipped rather than guessed at.
 */
export function previewCursor(session: HistorySession, limit = 120, home = homedir()): PreviewItem[] {
  const path = join(home, ".cursor", "acp-sessions", session.id, "store.db");
  if (!existsSync(path)) return [];
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true });
  } catch {
    return [];
  }
  const items: PreviewItem[] = [];
  try {
    const rows = db
      .prepare("SELECT rowid, data FROM (SELECT rowid, data FROM blobs ORDER BY rowid DESC LIMIT 400) ORDER BY rowid")
      .all() as any[];
    for (const row of rows) {
      const raw = Buffer.from(row.data);
      if (raw.length === 0 || raw[0] !== 0x7b) continue;
      let value: any;
      try {
        value = JSON.parse(raw.toString("utf8"));
      } catch {
        continue;
      }
      if (value.role !== "user" && value.role !== "assistant") continue;
      const text = clip(blocksText(value.content));
      if (text) items.push({ id: `c${row.rowid}`, kind: value.role, text });
    }
  } catch {
    // An unavailable/opaque store is a metadata-only preview.
  } finally {
    db.close();
  }
  return items.slice(-limit);
}

export function readSessionPreview(session: HistorySession, limit = 120, home = homedir()): PreviewItem[] {
  if (session.provider === "codex") return previewCodex(session, limit);
  if (session.provider === "pi") return previewPi(session, limit);
  return previewCursor(session, limit, home);
}
