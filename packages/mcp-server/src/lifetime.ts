/** Idle exit: the daemon frees its ports 2 min after the last shim detaches. */
export const DEFAULT_GRACE_MS = 120_000;

export interface LifetimeOptions {
  graceMs?: number;
  onExpire: () => void;
}

/**
 * Daemon self-termination policy: exit graceMs (default 2 min) after the last
 * client detaches. Replaces the parent-PID heartbeat — a daemon whose own
 * session ended keeps serving other attached sessions.
 */
export class DaemonLifetime {
  private timer: NodeJS.Timeout | null = null;
  private disposed = false;
  private readonly graceMs: number;

  constructor(private opts: LifetimeOptions) {
    this.graceMs = opts.graceMs ?? DEFAULT_GRACE_MS;
  }

  update(agentCount: number): void {
    if (this.disposed) return;
    if (agentCount > 0) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      return;
    }
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.opts.onExpire();
      }, this.graceMs);
    }
  }

  /** Latches: any update() after dispose() is a no-op. */
  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
