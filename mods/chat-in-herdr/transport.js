// The link to the Runtime: newline-delimited JSON over loopback TCP. Herdr's
// WebSocket takes about 70 ms per round trip and refuses a burst of requests
// ("command queue is full"); its raw socket takes about 0.2 ms.
import net from "net";

// A hot reload doesn't close the old build's socket (it would live until
// QuickJS collects it), so a new build closes the links older ones left.
const LINKS = Symbol.for("chat-in-herdr.links");
const BUILDS = Symbol.for("chat-in-herdr.builds");
const BUILD = (globalThis[BUILDS] = (globalThis[BUILDS] ?? 0) + 1);

const NEWLINE = 10;
const READ_MAX = 1 << 20;

// A read gives up after about 30 s without data though the socket is fine.
const idle = (error) => /timed out|temporarily unavailable|WouldBlock|os error (35|10035|10060)/i.test(String(error?.message ?? error));

function join(chunks) {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

// The Runtime sends ASCII only (other characters as \uXXXX): this host's Buffer
// decodes everything to "" and there is no TextDecoder.
function ascii(bytes) {
  let out = "";
  for (let at = 0; at < bytes.length; at += 8192) out += String.fromCharCode.apply(null, bytes.subarray(at, at + 8192));
  return out;
}

export async function openLink(port) {
  const links = (globalThis[LINKS] ??= new Set());
  for (const link of [...links]) if (link.build < BUILD) link.close();
  const socket = await net.connect("127.0.0.1", port);
  let closed = false;
  let partial = []; // the chunks of a message whose end hasn't arrived
  const link = {
    build: BUILD,
    send: (message) => socket.write(JSON.stringify(message) + "\n"),
    /** The next complete messages, as text; null once the link is closed. */
    async next() {
      while (!closed) {
        let chunk;
        try {
          chunk = await socket.read(READ_MAX);
        } catch (error) {
          if (closed) return null;
          if (idle(error)) continue;
          throw error;
        }
        if (chunk === null) return null;
        const end = chunk.lastIndexOf(NEWLINE);
        if (end < 0) {
          partial.push(chunk);
          continue;
        }
        const text = ascii(join([...partial, chunk.subarray(0, end)]));
        partial = end + 1 < chunk.length ? [chunk.slice(end + 1)] : [];
        return text.split("\n").filter(Boolean);
      }
      return null;
    },
    close() {
      if (closed) return;
      closed = true;
      links.delete(link);
      try {
        socket.close();
      } catch {}
    },
  };
  links.add(link);
  return link;
}
