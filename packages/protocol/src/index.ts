export const PROTOCOL_VERSION = 1 as const;

export type ClientHello = {
  t: "hello";
  v: number;
  token: string;
  client?: string;
};

export type ServerWelcome = {
  t: "welcome";
  v: number;
  protocol: number;
  runtimeId: string;
  epoch: string;
  pid: number;
  buildId?: string;
};

export type ClientRequest = {
  t: "req";
  id: string;
  op: string;
  [key: string]: unknown;
};

export type ServerResponse =
  | { t: "res"; id: string; ok: true; data?: unknown }
  | { t: "res"; id: string; ok: false; error: { code: string; message: string; retryable?: boolean } };

export type ClientMessage = ClientHello | ClientRequest | { t: "ack"; n?: number };
export type ServerMessage = ServerWelcome | ServerResponse | { t: "status"; [key: string]: unknown };

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isClientHello(value: unknown): value is ClientHello {
  return (
    isObject(value) &&
    value.t === "hello" &&
    typeof value.v === "number" &&
    typeof value.token === "string"
  );
}

export function isClientRequest(value: unknown): value is ClientRequest {
  return (
    isObject(value) &&
    value.t === "req" &&
    typeof value.id === "string" &&
    typeof value.op === "string"
  );
}
