import { createServer, type Server, type Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";

/** One connected client. */
export interface Peer {
  send(text: string): void;
  close(): void;
}

export interface PeerHandler {
  message(text: string): void;
  closed(): void;
}

const MAX_LINE = 32 * 1024 * 1024;

/** The same JSON in plain ASCII: the mod's host has no working UTF-8 decoder for raw bytes. */
export function asciiJson(json: string): string {
  return json.replace(/[\u0080-\uffff]+/g, (run) => {
    let out = "";
    for (let i = 0; i < run.length; i++) out += "\\u" + run.charCodeAt(i).toString(16).padStart(4, "0");
    return out;
  });
}

/**
 * Newline-delimited JSON over loopback TCP. Herdr's mod WebSocket takes about
 * 70 ms per round trip (its runtime polls); its raw socket takes about 0.2 ms.
 * A client's first line must be a hello carrying the token from runtime.json.
 */
export function listenTcp(accept: (peer: Peer) => PeerHandler, port = 0): Promise<Server> {
  const server = createServer((socket: Socket) => {
    socket.setNoDelay(true);
    let closing = false;
    const peer: Peer = {
      send: (text) => {
        if (socket.writable) socket.write(asciiJson(text) + "\n", "latin1");
      },
      close: () => {
        closing = true;
        socket.end();
        // A client that never reads its EOF must not hold the server open.
        setTimeout(() => socket.destroy(), 500).unref();
      },
    };
    const handler = accept(peer);
    const decoder = new StringDecoder("utf8");
    let pending = "";
    socket.on("data", (chunk) => {
      pending += decoder.write(chunk);
      let start = 0;
      for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n", start)) {
        const line = pending.slice(start, end).trim();
        start = end + 1;
        if (line && !closing) handler.message(line);
      }
      pending = pending.slice(start);
      if (pending.length > MAX_LINE) socket.destroy();
    });
    socket.on("error", () => {});
    socket.on("close", () => handler.closed());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      server.on("error", () => {});
      resolve(server);
    });
  });
}
