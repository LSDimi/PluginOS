/** A write to a file counts as "recent" for this long (global constraints). */
export const SAME_FILE_WINDOW_MS = 300_000;

/** A queued write was dropped before it started: nothing was sent to Figma. */
export class WriteNotStartedError extends Error {
  constructor(
    message: string,
    readonly reason: "aborted" | "queue-timeout"
  ) {
    super(message);
  }
}

export interface QueueSession {
  id: string;
  label: string;
}

export interface RunOptions<T> {
  /** The caller gave up: a write still queued is dropped, never run. */
  signal?: AbortSignal;
  /** Longest wait in the queue, from enqueue (the call's own timeout). */
  waitMs?: number;
  /** Whether a settled value counts as a successful write (default: yes). */
  succeeded?: (value: T) => boolean;
}

/**
 * Per-file write queue for the shared daemon: writes to one file run one at
 * a time in arrival order (a failed write does not block the next); different
 * files run concurrently. Reads never enter it. It also remembers which
 * session wrote to each file last, to tell another session it was not alone.
 * That memory lives in the daemon process, so same-file notes reset after a
 * daemon handover.
 */
export class WriteQueue {
  private tails = new Map<string, Promise<unknown>>();
  private ahead = new Map<string, number>();
  private pending = 0;
  /** fileId -> sessionId -> { label, at } */
  private writers = new Map<string, Map<string, { label: string; at: number }>>();

  constructor(private clock: () => number = Date.now) {}

  /**
   * `fn` may call `hold(settled)` when its caller is answered before Figma
   * is really done (an unconfirmed cancel, an idle timeout): the caller's
   * promise settles at once, but the file's slot stays taken until
   * `settled` does. The holder must make `settled` end (a late result,
   * the socket closing, a hard cap): the queue only waits for it.
   */
  run<T>(
    fileId: string,
    session: QueueSession,
    fn: (hold: (settled: Promise<unknown>) => void) => Promise<T>,
    opts: RunOptions<T> = {}
  ): Promise<{ value: T; note?: string }> {
    const prev = this.tails.get(fileId) ?? Promise.resolve();
    const writesAhead = this.ahead.get(fileId) ?? 0;
    this.ahead.set(fileId, writesAhead + 1);
    this.pending++;

    let started = false;
    let dropped = false;
    let itemDone: () => void = () => {};
    const done = new Promise<void>((r) => (itemDone = r));
    // The next write waits for everything before this one and for this one itself.
    this.tails.set(
      fileId,
      prev.then(() => done)
    );

    return new Promise<{ value: T; note?: string }>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = (): void =>
        drop(new WriteNotStartedError("Cancelled before it was sent; nothing ran.", "aborted"));
      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
      };
      const drop = (err: WriteNotStartedError): void => {
        if (started || dropped) return;
        dropped = true;
        cleanup();
        this.pending--;
        this.leave(fileId);
        reject(err);
        itemDone();
      };

      if (opts.signal?.aborted) {
        onAbort();
        return;
      }
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      if (opts.waitMs !== undefined) {
        timer = setTimeout(
          () =>
            drop(
              new WriteNotStartedError(
                `Nothing was sent: this write waited ${opts.waitMs}ms in the queue for this ` +
                  `file with ${writesAhead} other write${writesAhead === 1 ? "" : "s"} ahead ` +
                  "of it. Nothing was changed. Retry when the file is less busy.",
                "queue-timeout"
              )
            ),
          opts.waitMs
        );
      }

      const turn = async (): Promise<void> => {
        if (dropped) return;
        started = true;
        cleanup();
        let held: Promise<unknown> | undefined;
        const hold = (settled: Promise<unknown>): void => {
          held = settled;
        };
        try {
          resolve(await this.exec(fileId, session, () => fn(hold), opts.succeeded));
        } catch (e) {
          reject(e);
        } finally {
          // The caller has its answer; the slot frees when Figma is done.
          if (held) await held.catch(() => {});
          this.pending--;
          this.leave(fileId);
          itemDone();
        }
      };
      void prev.then(turn, turn);
    });
  }

  private leave(fileId: string): void {
    const n = (this.ahead.get(fileId) ?? 1) - 1;
    if (n <= 0) {
      this.ahead.delete(fileId);
    } else {
      this.ahead.set(fileId, n);
    }
  }

  private async exec<T>(
    fileId: string,
    session: QueueSession,
    fn: () => Promise<T>,
    succeeded?: (value: T) => boolean
  ): Promise<{ value: T; note?: string }> {
    const others = this.describeOthers(fileId, session);
    const value = await fn();
    if (!succeeded || succeeded(value)) this.record(fileId, session);
    return others.length > 0
      ? { value, note: `Also edited by ${others.join(", ")} in the last 5 min.` }
      : { value };
  }

  private record(fileId: string, session: QueueSession): void {
    const now = this.clock();
    let m = this.writers.get(fileId);
    if (!m) this.writers.set(fileId, (m = new Map()));
    m.set(session.id, { label: session.label, at: now });
    for (const [id, w] of m) if (now - w.at > SAME_FILE_WINDOW_MS) m.delete(id);
  }

  /** Display names of other recent writers; a label equal to the caller's reads "another <label> session". */
  private describeOthers(fileId: string, session: QueueSession): string[] {
    return this.recentWriters(fileId, session.id).map((label) =>
      label === session.label ? `another ${label} session` : label
    );
  }

  /** True while any write is queued or running. */
  busy(): boolean {
    return this.pending > 0;
  }

  /** Labels of sessions (other than `exceptSessionId`) that wrote to `fileId` in the last 5 min. */
  recentWriters(fileId: string, exceptSessionId: string, now: number = this.clock()): string[] {
    const m = this.writers.get(fileId);
    if (!m) return [];
    const out: string[] = [];
    for (const [id, w] of m) {
      if (id !== exceptSessionId && now - w.at <= SAME_FILE_WINDOW_MS) out.push(w.label);
    }
    return out;
  }
}
