import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import WebSocket from "ws";
import { createRunOperationMessage } from "@pluginos/shared";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";

// Ports 9850-9859 only (never the live 9499-9510 range).

function open(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url);
  return new Promise((resolve, reject) => {
    ws.once("message", () => resolve(ws)); // SERVER_HELLO
    ws.once("error", reject);
  });
}

function status(ws: WebSocket, fileId: string, fileName = fileId): void {
  ws.send(JSON.stringify({ type: "status", fileId, fileName, currentPage: "P" }));
}

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("WebSocketPluginBridge close and socket identity", () => {
  let bridge: WebSocketPluginBridge | null = null;
  let http: Server | null = null;
  const clients: WebSocket[] = [];

  afterEach(async () => {
    for (const c of clients.splice(0)) c.terminate();
    if (bridge) await bridge.close();
    bridge = null;
    if (http?.listening) await new Promise<void>((r) => http!.close(() => r()));
    http = null;
  });

  it("close() resolves promptly while a socket never sent a status (noServer mode)", async () => {
    http = createServer();
    bridge = new WebSocketPluginBridge({
      httpServer: http,
      portRange: [9850, 9850],
      heartbeatMs: 0,
    });
    await bridge.start();
    clients.push(await open("ws://127.0.0.1:9850/"));

    const outcome = await Promise.race([
      bridge.close().then(() => "closed"),
      new Promise((r) => setTimeout(() => r("hung"), 2000)),
    ]);
    bridge = null;
    expect(outcome).toBe("closed");
  });

  it("close() resolves promptly while a socket is waiting to restamp", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9851, 9851], heartbeatMs: 0 });
    await bridge.start();
    const a = await open("ws://127.0.0.1:9851");
    const b = await open("ws://127.0.0.1:9851");
    clients.push(a, b);
    status(a, "dup");
    await until(() => bridge!.isConnected("dup"));
    const restamp = new Promise((r) => b.once("message", r));
    status(b, "dup"); // told to restamp; never answers
    await restamp;

    const outcome = await Promise.race([
      bridge.close().then(() => "closed"),
      new Promise((r) => setTimeout(() => r("hung"), 2000)),
    ]);
    bridge = null;
    expect(outcome).toBe("closed");
  });

  it("a closing socket rejects only its own pending requests, not a successor's on the same id", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9852, 9852], heartbeatMs: 0 });
    await bridge.start();
    const a = await open("ws://127.0.0.1:9852");
    clients.push(a);
    status(a, "f1");
    await until(() => bridge!.isConnected("f1"));

    // A starts closing but never finishes the handshake (paused): the
    // server sees it CLOSING, so a reloaded plugin (B) may take "f1".
    a.close();
    (a as unknown as { _socket: { pause(): void } })._socket.pause();
    const b = await open("ws://127.0.0.1:9852");
    clients.push(b);
    b.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as { type: string; id?: string };
      if (m.type === "run_operation") {
        setTimeout(() => {
          b.send(JSON.stringify({ type: "result", id: m.id, success: true, result: "from B" }));
        }, 100);
      }
    });
    await new Promise((r) => setTimeout(r, 50));
    status(b, "f1");
    await new Promise((r) => setTimeout(r, 50));

    const call = bridge.sendAndWait(createRunOperationMessage("op", {}), 3000, "f1");
    a.terminate(); // A's close lands while B's request is in flight
    const result = await call;
    expect(result.result).toBe("from B");
  });
});
