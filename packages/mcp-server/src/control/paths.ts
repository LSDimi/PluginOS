import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_CONTROL_PORT = 9499;

/** Base state dir: `PLUGINOS_STATE_DIR` (tests) or `~/.pluginos`. */
function baseStateDir(): string {
  return process.env.PLUGINOS_STATE_DIR ?? join(homedir(), ".pluginos");
}

/** 1.x state lives under `<base>/v1/`; pre-1.0 builds never look here. */
export function stateDirV1(): string {
  return join(baseStateDir(), "v1");
}

/** Control port from `PLUGINOS_CONTROL_PORT`, default 9499. */
export function controlPortFromEnv(): number {
  const raw = process.env.PLUGINOS_CONTROL_PORT;
  if (raw && /^\d{1,5}$/.test(raw)) {
    const port = Number(raw);
    if (port > 0 && port <= 65535) return port;
  }
  return DEFAULT_CONTROL_PORT;
}

/**
 * Pre-1.0 state dir (`~/.pluginos`). Read-only use by diagnose/doctor:
 * 1.x never writes `server.pid*` or the legacy `state.json`.
 */
export function legacyStateDir(): string {
  return join(homedir(), ".pluginos");
}
