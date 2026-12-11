/** A write to a file counts as "recent" for this long (global constraints). */
export const SAME_FILE_WINDOW_MS = 300_000;

/**
 * Per-file write queue for the shared daemon: writes to one file run one at
 * a time in arrival order (a failed write does not block the next); different
 * files run concurrently. Reads never enter it. It also remembers which
 * session wrote to each file last, to tell another session it was not alone.
 */
export class WriteQueue {
  private tails = new Map<string, Promise<unknown>>();
  private pending = 0;
  private writers = new Map<string, Map<string, number>>();

  constructor(private clock: () => number = Date.now) {}

  async run<T>(
    fileId: string,
    sessionLabel: string,
    fn: () => Promise<T>
  ): Promise<{ value: T; note?: string }> {
    const prev = this.tails.get(fileId) ?? Promise.resolve();
    this.pending++;
    const mine = prev.then(
      () => this.exec(fileId, sessionLabel, fn),
      () => this.exec(fileId, sessionLabel, fn)
    );
    const tail = mine.catch(() => undefined);
    this.tails.set(fileId, tail);
    try {
      return await mine;
    } finally {
      this.pending--;
      if (this.tails.get(fileId) === tail) this.tails.delete(fileId);
    }
  }

  private async exec<T>(
    fileId: string,
    sessionLabel: string,
    fn: () => Promise<T>
  ): Promise<{ value: T; note?: string }> {
    const others = this.recentWriters(fileId, sessionLabel);
    try {
      const value = await fn();
      return others.length > 0
        ? { value, note: `Also edited by ${others.join(", ")} in the last 5 min.` }
        : { value };
    } finally {
      let m = this.writers.get(fileId);
      if (!m) this.writers.set(fileId, (m = new Map()));
      m.set(sessionLabel, this.clock());
    }
  }

  /** True while any write is queued or running. */
  busy(): boolean {
    return this.pending > 0;
  }

  /** Labels (other than `exceptLabel`) that wrote to `fileId` in the last 5 min. */
  recentWriters(fileId: string, exceptLabel: string, now: number = this.clock()): string[] {
    const m = this.writers.get(fileId);
    if (!m) return [];
    const out: string[] = [];
    for (const [label, at] of m) {
      if (label !== exceptLabel && now - at <= SAME_FILE_WINDOW_MS) out.push(label);
    }
    return out;
  }
}
