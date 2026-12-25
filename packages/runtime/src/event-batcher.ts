type Message = Record<string, unknown>;

/**
 * Agents stream one event per token. Consecutive deltas of the same item are
 * merged for up to `intervalMs`, so a client redraws per batch, not per token.
 * Order is kept: any other event sends what is waiting first.
 */
export class EventBatcher {
  private readonly waiting: Message[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly emit: (message: Message) => void;
  private readonly intervalMs: number;

  constructor(emit: (message: Message) => void, intervalMs = 24) {
    this.emit = emit;
    this.intervalMs = intervalMs;
  }

  push(message: Message): void {
    if (message.event !== "session.delta") {
      this.flush();
      this.emit(message);
      return;
    }
    const last = this.waiting[this.waiting.length - 1];
    if (last && last.key === message.key && last.itemId === message.itemId) {
      last.delta = String(last.delta ?? "") + String(message.delta ?? "");
    } else {
      this.waiting.push({ ...message });
    }
    this.timer ??= setTimeout(() => this.flush(), this.intervalMs);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const message of this.waiting.splice(0)) this.emit(message);
  }
}
