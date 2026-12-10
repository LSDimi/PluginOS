import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { EventEmitter } from "node:events";
import type WebSocket from "ws";
import { WebSocketServer } from "ws";
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js";
import type { IPluginBridge } from "@pluginos/shared";
import { UpgradeRouter } from "../../agent/upgrade-router.js";
import { AgentEndpoint } from "../../agent/daemon-endpoint.js";
import { WsJsonRpcTransport } from "../../agent/ws-json-rpc-transport.js";
import { AGENT_PATH, createDaemonHello } from "../../agent/protocol.js";
import { connectDaemonLink, awaitDaemonHello } from "../daemon-link.js";

const PORT = 9713;

function mockBridge(): IPluginBridge {
  return {
    sendAndWait: vi.fn().mockResolvedValue({ id: "t", type: "result", success: true, result: [] }),
    getStatus: vi.fn().mockReturnValue({
      connected: false,
      fileId: null,
      fileName: null,
      currentPage: null,
      port: PORT,
      connectedFiles: 0,
      rest: null,
    }),
    listFiles: vi.fn().mockReturnValue([]),
    isConnected: vi.fn().mockReturnValue(false),
  };
}

describe("connectDaemonLink", () => {
  let httpServer: Server;
  let endpoint: AgentEndpoint;

  beforeEach(async () => {
    httpServer = createServer();
    const router = new UpgradeRouter(httpServer);
    endpoint = new AgentEndpoint(mockBridge(), "0.7.0");
    endpoint.register(router);
    await new Promise<void>((r) => httpServer.listen(PORT, "127.0.0.1", r));
  });

  afterEach(async () => {
    await endpoint.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });

  it("handshakes, reports the daemon version, and serves MCP", async () => {
    const link = await connectDaemonLink(PORT, "0.7.0");
    expect(link.serverVersion).toBe("0.7.0");
    const tools = await link.client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("get_status");
    await link.close();
  });

  it("fires onClose when the daemon side drops the socket", async () => {
    const link = await connectDaemonLink(PORT, "0.7.0");
    const closed = new Promise<void>((r) => link.onClose(r));
    await endpoint.close();
    await closed; // resolves — no assertion needed beyond completion
  });

  it("rejects when nothing listens on the port", async () => {
    await expect(connectDaemonLink(9799, "0.7.0")).rejects.toThrow();
  });
});

describe("connectDaemonLink: frames right behind DAEMON_HELLO", () => {
  const RAW_PORT = 9714;
  let wss: WebSocketServer;

  afterEach(async () => {
    for (const c of wss.clients) c.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
  });

  // An idle daemon offers the handover in the same tick it greets a newer
  // shim (AgentEndpoint.attachAgent -> onAttach -> HandoverCoordinator), so
  // the three frames usually arrive in one TCP read. The ws client emits
  // them back to back; none may be lost before the transport listens.
  it("delivers HANDOVER_OFFER and HANDOVER_STATE sent in the same tick as the hello", async () => {
    wss = new WebSocketServer({ host: "127.0.0.1", port: RAW_PORT, path: AGENT_PATH });
    await new Promise<void>((r) => wss.once("listening", () => r()));
    wss.on("connection", (ws) => {
      ws.once("message", () => {
        ws.send(JSON.stringify(createDaemonHello("1.0.0")));
        ws.send(JSON.stringify({ type: "HANDOVER_OFFER" }));
        ws.send(JSON.stringify({ type: "HANDOVER_STATE", sessions: [] }));
        const server = new McpServer({ name: "d", version: "1.0.0" }, { capabilities: {} });
        void server.connect(new WsJsonRpcTransport(ws));
      });
    });

    const link = await connectDaemonLink(RAW_PORT, "1.0.1");
    const seen: string[] = [];
    link.onControl?.((msg) => seen.push(msg.type));
    const deadline = Date.now() + 1000;
    while (seen.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual(["HANDOVER_OFFER", "HANDOVER_STATE"]);
    await link.close();
  });
});

describe("awaitDaemonHello", () => {
  // A raw TCP/WS peer reset doesn't reliably surface as a socket "error"
  // event in `ws` (it typically shows up as a plain close) — so this uses
  // an EventEmitter double to pin down the exact regression: a socket
  // "error" during the hello phase must reject immediately, not linger
  // until the handshake timeout.
  function fakeSocket(): WebSocket {
    const emitter = new EventEmitter() as unknown as WebSocket;
    emitter.close = vi.fn() as unknown as WebSocket["close"];
    return emitter;
  }

  it("rejects immediately when the socket errors during the hello phase, and cleans up its listeners", async () => {
    const socket = fakeSocket();
    const start = Date.now();
    const promise = awaitDaemonHello(socket, 2000);
    const expectation = expect(promise).rejects.toThrow("connection reset");
    socket.emit("error", new Error("connection reset"));
    await expectation;
    expect(Date.now() - start).toBeLessThan(1500);
    expect(socket.listenerCount("message")).toBe(0);
    expect(socket.listenerCount("error")).toBe(0);
  });
});
