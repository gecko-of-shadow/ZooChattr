/** How new lines wait while a line is playing (`specs/tts-chirp3hd.md` T5). */
export type TtsQueueMode = "queue" | "latest";

export interface TtsUtterance {
  /** The chat message's id and writer: how a line that a moderator removes is found. */
  id: string;
  login?: string;
  channel: string;
  speakerKey: string;
  text: string;
  voice: string;
}

/** At most `maxSize` waiting lines. `queue` drops the oldest when full; `latest` keeps only the newest. */
export class TtsQueue {
  static readonly DEFAULT_MAX_SIZE = 8;
  private items: TtsUtterance[] = [];

  constructor(readonly maxSize = TtsQueue.DEFAULT_MAX_SIZE) {
    if (maxSize < 1) throw new Error("maxSize must be >= 1");
  }

  enqueue(utterance: TtsUtterance, mode: TtsQueueMode = "queue"): void {
    if (mode === "latest") {
      this.items = [utterance];
      return;
    }
    while (this.items.length >= this.maxSize) this.items.shift();
    this.items.push(utterance);
  }

  poll(): TtsUtterance | undefined {
    return this.items.shift();
  }

  clear(): void {
    this.items = [];
  }

  /** Drops the waiting lines that match. True when there were any. */
  remove(match: (utterance: TtsUtterance) => boolean): boolean {
    const kept = this.items.filter((u) => !match(u));
    const removed = kept.length < this.items.length;
    this.items = kept;
    return removed;
  }

  /** Channels with waiting lines. */
  channels(): string[] {
    return [...new Set(this.items.map((u) => u.channel))];
  }

  get size(): number {
    return this.items.length;
  }
}
