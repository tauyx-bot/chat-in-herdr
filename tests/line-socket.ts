import { EventEmitter } from "node:events";
import { connect, type Socket } from "node:net";

/** A Runtime connection for tests: "open", "message" (one JSON line), "close", "error". */
export class LineSocket extends EventEmitter {
  closed = false;
  private readonly socket: Socket;

  constructor(port: number) {
    super();
    this.socket = connect(port, "127.0.0.1");
    this.socket.setEncoding("utf8");
    let buffer = "";
    this.socket.on("data", (chunk) => {
      const lines = (buffer + String(chunk)).split("\n");
      buffer = lines.pop()!;
      for (const line of lines) this.emit("message", line);
    });
    this.socket.on("connect", () => this.emit("open"));
    this.socket.on("error", (error) => this.emit("error", error));
    this.socket.on("close", () => {
      this.closed = true;
      this.emit("close");
    });
  }

  send(text: string): void {
    this.socket.write(text + "\n");
  }

  close(): void {
    this.socket.end();
  }
}