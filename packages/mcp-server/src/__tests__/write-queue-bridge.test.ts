import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { createRunOperationMessage } from "@pluginos/shared";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";
import { AgentEndpoint } from "../agent/daemon-endpoint.js";

// Port 9860 only (never the live 9499-9510 range).

describe("bridge write queue", () => {
  let bridge: WebSocketPluginBridge | null = null;
  let plugin: WebSocket | null = null;

  afterEach(async () => {
    plugin?.terminate();
    if (bridge) await bridge.close();
    bridge = null;
    plugin = null;
  });

  it("serialises writes per file, lets reads through, and reports busy", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9860, 9860], heartbeatMs: 0 });
    await bridge.start();
    plugin = new WebSocket("ws://127.0.0.1:9860");
    await new Promise((r) => plugin!.once("message", r));
    const started: string[] = [];
    plugin.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as { id?: string; type: string; operation?: string };
      if (m.type !== "run_operation") return;
      started.push(m.operation!);
      const delay = m.operation === "w1" ? 80 : 0;
      setTimeout(
        () => plugin!.send(JSON.stringify({ type: "result", id: m.id, success: true, result: {} })),
        delay
      );
    });
    plugin.send(JSON.stringify({ type: "status", fileId: "f", fileName: "F", currentPage: "P" }));
    while (!bridge.isConnected("f")) await new Promise((r) => setTimeout(r, 10));

    const msg = (op: string, label: string) =>
      createRunOperationMessage(op, {}, { id: label, label });
    const w1 = bridge.sendAndWait(msg("w1", "S1"), 3000, "f", "write");
    const w2 = bridge.sendAndWait(msg("w2", "S2"), 3000, "f", "write");
    const r = bridge.sendAndWait(msg("rd", "S3"), 3000, "f", "read");
    expect(bridge.writesBusy()).toBe(true);
    await r;
    expect(started).not.toContain("w2"); // the read finished while w1 held the queue
    const [, second] = await Promise.all([w1, w2]);
    expect(started).toContain("w1");
    expect(started.indexOf("w1")).toBeLessThan(started.indexOf("w2"));
    expect(second.queueNote).toBe("Also edited by S1 in the last 5 min.");
    expect(bridge.writesBusy()).toBe(false);
  });

  it("AgentEndpoint.isIdle() is false while the bridge reports queued writes", () => {
    let busy = true;
    const b = { writesBusy: () => busy } as never;
    const endpoint = new AgentEndpoint(b, "0.7.0");
    expect(endpoint.isIdle()).toBe(false);
    busy = false;
    expect(endpoint.isIdle()).toBe(true);
  });
});
