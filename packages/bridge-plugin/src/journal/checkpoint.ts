// Sparse version-history checkpoints: one named Figma version per session per
// file, saved before the session's first write, so a user can always roll back
// an agent's work. Recorded in root plugin data `pluginos/checkpointed/<sessionId>`
// (the title). A null or failed checkpoint never blocks the write.
import type { SessionContext } from "@pluginos/shared";
import { hasApi } from "../operations/support";

export const CHECKPOINTED_KEY_PREFIX = "pluginos/checkpointed/";

export interface CheckpointOptions {
  /** False when checkpoints are off (PLUGINOS_CHECKPOINTS=off): nothing is saved. */
  enabled: boolean;
  /** Save again even if this session already has one (bulk applies, manual op). */
  force: boolean;
  /**
   * Stop waiting after this many ms and resolve null (writes pass
   * CHECKPOINT_WAIT_MS). The save keeps going and, if it finishes, still
   * records its title, so the session's next write finds it.
   */
  waitMs?: number;
}

export function checkpointTitle(session: SessionContext, op: string): string {
  return `PluginOS · ${session.label} · ${op}`;
}

// Two writes racing for the same session's first checkpoint share one save.
const inFlight = new Map<string, Promise<string | null>>();

async function save(
  figma: any,
  session: SessionContext,
  op: string,
  opts: CheckpointOptions
): Promise<string | null> {
  const key = CHECKPOINTED_KEY_PREFIX + session.id;
  try {
    if (!opts.force) {
      const existing = figma.root.getPluginData(key);
      if (existing) return existing;
    }
    // Not every editor offers version history to plugins: no checkpoint there.
    if (!hasApi(figma, "saveVersionHistoryAsync")) return null;
    const title = checkpointTitle(session, op);
    await figma.saveVersionHistoryAsync(title);
    try {
      figma.root.setPluginData(key, title);
    } catch {
      // the version exists; failing to record it only risks one extra checkpoint
    }
    return title;
  } catch {
    return null;
  }
}

export function ensureCheckpoint(
  session: SessionContext,
  op: string,
  opts: CheckpointOptions
): Promise<string | null> {
  if (!opts.enabled) return Promise.resolve(null);
  const figma = (globalThis as any).figma;
  if (!figma) return Promise.resolve(null);
  const key = session.id;
  const pending = inFlight.get(key);
  if (pending && !opts.force) {
    return opts.waitMs === undefined ? pending : bounded(pending, opts.waitMs);
  }
  // save() never rejects; clear the slot when it settles (ES2015 target: no .finally).
  const p: Promise<string | null> = save(figma, session, op, opts).then((t) => {
    if (inFlight.get(key) === p) inFlight.delete(key);
    return t;
  });
  inFlight.set(key, p);
  return opts.waitMs === undefined ? p : bounded(p, opts.waitMs);
}

function bounded(p: Promise<string | null>, ms: number): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then((t) => {
      clearTimeout(timer);
      resolve(t);
    });
  });
}

export const NO_CHECKPOINT_NOTE =
  "no checkpoint (saving a version failed or took too long; the write went ahead)";

/** Append the "no checkpoint" text to an existing `_note` instead of replacing it. */
export function addNoCheckpointNote(existing: unknown): string {
  return typeof existing === "string" && existing
    ? `${existing} ${NO_CHECKPOINT_NOTE}`
    : NO_CHECKPOINT_NOTE;
}
