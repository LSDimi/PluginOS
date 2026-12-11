import { describe, it, expect, afterEach, vi } from "vitest";
import WebSocket from "ws";
import { createRunOperationMessage, IDLE_TIMEOUT_MS } from "@pluginos/shared";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";
import { WriteNotStartedError } from "../write-queue.js";

// Port 9880 only (never the live 9499-9510 range).
const PORT = 9880;

type Frame = { type: string; id?: string; progress?: boolean };

/** Waits on socket I/O with setImmediate, so it also works under fake setTimeout. */
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = performance.now() + 3000;
  while (!cond()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setImmediate(r));
  }
}
const SESSION = { id: "s1", label: "Claude Code" };

describe("bridge progress, idle timeout and cancel", () => {
  let bridge: WebSocketPluginBridge | null = null;
  let plugin: WebSocket | null = null;

  afterEach(async () => {
    vi.useRealTimers();
    plugin?.terminate();
    plugin = null;
    if (bridge) await bridge.close();
    bridge = null;
  });

  async function setup() {
    bridge = new WebSocketPluginBridge({ portRange: [PORT, PORT], heartbeatMs: 0 });
    await bridge.start();
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    plugin = ws;
    const frames: Frame[] = [];
    ws.on("message", (raw) => frames.push(JSON.parse(raw.toString()) as Frame));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "status", fileId: "f1", fileName: "F", currentPage: "P" }));
    await until(() => bridge!.isConnected("f1"), "file registered");
    const requests = () => frames.filter((f) => f.type === "run_operation");
    const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
    return { ws, frames, requests, send };
  }

  it("exports a 60 s idle timeout", () => {
    expect(IDLE_TIMEOUT_MS).toBe(60000);
  });

  it("progress resets idle timeout without a client token", async () => {
    const { requests, send } = await setup();
    const msg = createRunOperationMessage("audit_motion", {}, SESSION);
    const p = bridge!.sendAndWait(msg, 300, "f1", "read");
    await until(() => requests().length === 1, "request");
    for (let i = 1; i <= 5; i++) {
      await new Promise((r) => setTimeout(r, 200));
      send({ type: "PROGRESS", id: msg.id, done: i, total: 5 });
    }
    await new Promise((r) => setTimeout(r, 100));
    send({ type: "result", id: msg.id, success: true, result: { ok: 1 } });
    const r = await p;
    expect(r.success).toBe(true);
    expect(r.result).toEqual({ ok: 1 });
  });

  it("forwards progress to onProgress and sets progress: true", async () => {
    const { requests, send } = await setup();
    const msg = createRunOperationMessage("audit_motion", {}, SESSION);
    const seen: unknown[] = [];
    const p = bridge!.sendAndWait(msg, 2000, "f1", "read", undefined, (x) => seen.push(x));
    await until(() => requests().length === 1, "request");
    expect(requests()[0]!.progress).toBe(true);
    send({ type: "PROGRESS", id: msg.id, done: 2, total: 4, message: "half" });
    await until(() => seen.length === 1, "progress");
    send({ type: "result", id: msg.id, success: true, result: {} });
    await p;
    expect(seen).toEqual([{ done: 2, total: 4, message: "half" }]);
  });

  it("idle timeout", async () => {
    await setup();
    const msg = createRunOperationMessage("audit_motion", {}, SESSION);
    const t0 = Date.now();
    await expect(bridge!.sendAndWait(msg, 300, "f1", "read")).rejects.toThrow(
      "No response or progress for 300 ms"
    );
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(1500);
  });

  it("abort after send emits CANCEL", async () => {
    const { frames, requests, send } = await setup();
    const msg = createRunOperationMessage("audit_motion", {}, SESSION);
    const ac = new AbortController();
    const p = bridge!.sendAndWait(msg, 5000, "f1", "read", ac.signal);
    await until(() => requests().length === 1, "request");
    ac.abort();
    await until(() => frames.some((f) => f.type === "CANCEL"), "CANCEL");
    expect(frames.find((f) => f.type === "CANCEL")).toEqual({ type: "CANCEL", id: msg.id });
    send({ type: "result", id: msg.id, success: true, result: { cancelled: true } });
    await p;
  });

  it("cancel confirmed", async () => {
    const { frames, requests, send } = await setup();
    const msg = createRunOperationMessage("set_fills", {}, SESSION);
    const ac = new AbortController();
    const p = bridge!.sendAndWait(msg, 5000, "f1", "write", ac.signal);
    await until(() => requests().length === 1, "request");
    ac.abort();
    await until(() => frames.some((f) => f.type === "CANCEL"), "CANCEL");
    send({ type: "result", id: msg.id, success: true, result: { cancelled: true, n: 3 } });
    const r = await p;
    expect(r.result).toEqual({ cancelled: true, n: 3 });
  });

  it("unconfirmed cancel", async () => {
    const { frames, requests } = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const msg = createRunOperationMessage("audit_motion", {}, SESSION);
    const ac = new AbortController();
    const p = bridge!.sendAndWait(msg, IDLE_TIMEOUT_MS, "f1", "read", ac.signal);
    const settled = vi.fn();
    p.then(settled, settled);
    await until(() => requests().length === 1, "request");
    ac.abort();
    await until(() => frames.some((f) => f.type === "CANCEL"), "CANCEL");
    await vi.advanceTimersByTimeAsync(4900);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await expect(p).rejects.toThrow(
      "Cancelled; the plugin did not confirm in 5 s, so the op may still finish."
    );
  });

  it("abort before send sends nothing", async () => {
    const { requests } = await setup();
    const msg = createRunOperationMessage("audit_motion", {}, SESSION);
    const ac = new AbortController();
    ac.abort();
    await expect(bridge!.sendAndWait(msg, 5000, "f1", "read", ac.signal)).rejects.toBeInstanceOf(
      WriteNotStartedError
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(requests()).toHaveLength(0);
  });

  it("no progress: true sent when onProgress absent", async () => {
    const { requests, send } = await setup();
    const msg = createRunOperationMessage("audit_motion", {}, SESSION);
    const p = bridge!.sendAndWait(msg, 2000, "f1", "read");
    await until(() => requests().length === 1, "request");
    expect("progress" in requests()[0]!).toBe(false);
    send({ type: "result", id: msg.id, success: true, result: {} });
    await p;
  });
});
