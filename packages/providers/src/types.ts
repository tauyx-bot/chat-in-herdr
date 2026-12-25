export type ProviderId = "codex" | "pi" | "cursor";

export interface LineTransport {
  writeLine(value: unknown): void;
  onLine(listener: (line: string) => void): () => void;
  onClose(listener: (info: unknown) => void): () => void;
  close(): Promise<void>;
}

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

export interface SessionSummary {
  id: string;
  title: string | null;
  cwd: string | null;
  updatedAt: number | null;
  raw?: unknown;
}

export interface Capabilities {
  models: boolean;
  thinking: boolean;
  plans: boolean;
  goals: boolean;
  asks: boolean;
  approvals: boolean;
  images: boolean;
  interrupt: boolean;
}

export interface AgentAdapter {
  readonly provider: ProviderId;
  onEvent(listener: (event: AgentEvent) => void): () => void;
  listSessions(limit?: number): Promise<SessionSummary[]>;
  openSession(sessionId?: string, cwd?: string): Promise<{ sessionId: string }>;
  send(text: string): Promise<{ accepted: true; turnId?: string | null }>;
  interrupt(): Promise<void>;
  capabilities(): Capabilities;
  close(): Promise<void>;
}
