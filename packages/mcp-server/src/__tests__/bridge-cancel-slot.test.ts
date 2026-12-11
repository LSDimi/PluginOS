import { describe, it, expect, afterEach, vi } from "vitest";
import WebSocket from "ws";
import { createRunOperationMessage } from "@pluginos/shared";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";

// Port 9883 only (never the live 9499-9510 range).
const PORT = 9883;

type Frame = { type: string; id?: string; operation?: string };

/** Waits on socket I/O with setImmediate, so it also works under fake setTimeout. */
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = performance.now() + 3000;
  while (!cond()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setImmediate(r));
  }
}

/** A few socket round-trips, for "nothing happened" checks. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

describe("write slot after an unconfirmed cancel", () => {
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
    const ops = () => frames.filter((f) => f.type === "run_operation").map((f) => f.operation);
    const idOf = (op: string) => frames.find((f) => f.operation === op)!.id!;
    const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
    return { ws, frames, ops, idOf, send };
  }

  async function abortFirstWrite(timeout: number) {
    const t = await setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ac = new AbortController();
    const w1 = bridge!.sendAndWait(
      createRunOperationMessage("w1", {}, { id: "S1", label: "A" }),
      timeout,
      "f1",
      "write",
      ac.signal
    );
    const w1Settled = vi.fn();
    w1.then(w1Settled, w1Settled);
    await until(() => t.ops().includes("w1"), "w1 sent");
    const w2 = bridge!.sendAndWait(
      createRunOperationMessage("w2", {}, { id: "S2", label: "B" }),
      timeout,
      "f1",
      "write"
    );
    w2.catch(() => {}); // asserted per test; avoids an unhandled rejection meanwhile
    ac.abort();
    await until(() => t.frames.some((f) => f.type === "CANCEL"), "CANCEL");
    await vi.advanceTimersByTimeAsync(5100);
    // The caller hears back at 5 s ...
    await expect(w1).rejects.toThrow("the plugin did not confirm in 5 s");
    return { ...t, w2 };
  }

  it("keeps the next write queued until the plugin's late result", async () => {
    const { ops, idOf, send, w2 } = await abortFirstWrite(60_000);
    // ... but the plugin may still be writing: the slot stays held.
    await settle();
    expect(ops()).not.toContain("w2");
    expect(bridge!.writesBusy()).toBe(true);

    send({ type: "result", id: idOf("w1"), success: true, result: { late: true } });
    await until(() => ops().includes("w2"), "w2 sent after w1's late result");
    send({ type: "result", id: idOf("w2"), success: true, result: {} });
    expect((await w2).success).toBe(true);
    expect(bridge!.writesBusy()).toBe(false);
  });

  it("releases the slot when the plugin's socket closes", async () => {
    const { ws, ops, w2 } = await abortFirstWrite(60_000);
    await settle();
    expect(bridge!.writesBusy()).toBe(true);
    ws.terminate();
    await expect(w2).rejects.toThrow();
    expect(ops()).not.toContain("w2");
    await until(() => !bridge!.writesBusy(), "slot released on close");
  });

  it("releases the slot at a hard cap if the plugin never answers", async () => {
    const { ops, w2, idOf, send } = await abortFirstWrite(10_000);
    await settle();
    expect(ops()).not.toContain("w2");
    // The second write's own wait (10 s) runs out first: it is dropped, nothing sent.
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(w2).rejects.toThrow("Nothing was sent");
    expect(bridge!.writesBusy()).toBe(true);
    // Hard cap: the request's idle window after the caller was told.
    await vi.advanceTimersByTimeAsync(5_100);
    await until(() => !bridge!.writesBusy(), "slot released at the cap");
    // A result after the cap is ignored.
    send({ type: "result", id: idOf("w1"), success: true, result: {} });
    await settle();
    expect(bridge!.writesBusy()).toBe(false);
  });
});
