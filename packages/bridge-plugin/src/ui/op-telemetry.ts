import type { LogEntry } from "./activity-log";

export interface OpTelemetryHandlers {
  showRunning: (running: boolean, op?: string, params?: Record<string, unknown>) => void;
  recordHistory: (entry: LogEntry) => void;
}

/**
 * OP_START / OP_END from the server: local display only, never forwarded to
 * code.ts. Returns true when the message was one of them.
 */
export function handleOpTelemetry(msg: any, h: OpTelemetryHandlers): boolean {
  if (msg?.type === "OP_START") {
    h.showRunning(true, msg.op, msg.params);
    return true;
  }
  if (msg?.type === "OP_END") {
    h.showRunning(false);
    h.recordHistory({
      op: msg.op,
      status: msg.status === "ok" ? "ok" : "error",
      durationMs: msg.durationMs ?? 0,
      params: msg.params ?? {},
      error: msg.error,
    });
    return true;
  }
  return false;
}
