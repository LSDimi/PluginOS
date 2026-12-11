import type { LogEntry } from "./activity-log";

export interface OpTelemetryHandlers {
  showRunning: (running: boolean, op?: string, params?: Record<string, unknown>) => void;
  recordHistory: (entry: LogEntry) => void;
}

/**
 * OP_START / OP_END from the server: local display only, never forwarded to
 * code.ts. The returned handler answers true when the message was one of them.
 * It counts ops in flight, so the first OP_END does not clear the running card
 * while another op still runs.
 */
export function createOpTelemetryHandler(h: OpTelemetryHandlers): (msg: any) => boolean {
  const inFlight: Array<{ op: string; params: Record<string, unknown> | undefined }> = [];
  return (msg) => {
    if (msg?.type === "OP_START") {
      inFlight.push({ op: msg.op, params: msg.params });
      h.showRunning(true, msg.op, msg.params);
      return true;
    }
    if (msg?.type === "OP_END") {
      const i = inFlight.findIndex((x) => x.op === msg.op);
      if (i >= 0) inFlight.splice(i, 1);
      const still = inFlight[inFlight.length - 1];
      if (still) h.showRunning(true, still.op, still.params);
      else h.showRunning(false);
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
  };
}
