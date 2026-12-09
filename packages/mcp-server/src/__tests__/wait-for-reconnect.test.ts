import { describe, it, expect, vi } from "vitest";
import type { IPluginBridge } from "@pluginos/shared";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import { createServer, type Server } from "node:http";
import { diagnose } from "../diagnose/scan.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

function testSession() {
  const registry = new SessionRegistry();
  return [registry.create("test"), registry] as const;
}

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function makeBridge(isConnected: () => boolean): IPluginBridge {
  return {
    sendAndWait: vi.fn(),
    getStatus: vi.fn().mockReturnValue({
      connected: isConnected(),
      fileId: "mock-file",
      fileName: "Mock File",
      currentPage: "Page 1",
      port: 9500,
      connectedFiles: 1,
      rest: "not_configured",
    }),
    listFiles: vi.fn().mockReturnValue([]),
    isConnected: vi.fn(isConnected),
  } as unknown as IPluginBridge;
}

async function setupClient(bridge: IPluginBridge) {
  const server = createPluginOSServer(bridge, ...testSession());
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return client;
}

describe("wait_for_reconnect tool", () => {
  it("returns connected immediately when bridge is already connected", async () => {
    const bridge = makeBridge(() => true);
    const client = await setupClient(bridge);
    const res = (await client.callTool({
      name: "wait_for_reconnect",
      arguments: { timeoutSec: 5 },
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(res.content[0].text);
    expect(payload.connected).toBe(true);
    expect(payload.waitedMs).toBeLessThan(700);
  });

  it("returns timeout response when bridge never connects", async () => {
    const bridge = makeBridge(() => false);
    const client = await setupClient(bridge);
    const res = (await client.callTool({
      name: "wait_for_reconnect",
      arguments: { timeoutSec: 2 },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    const payload = JSON.parse(res.content[0].text);
    expect(payload.connected).toBe(false);
    expect(payload.waitedMs).toBeGreaterThanOrEqual(2000);
  }, 5000);

  it("returns connected when bridge connects mid-wait", async () => {
    let connected = false;
    const bridge = makeBridge(() => connected);
    const client = await setupClient(bridge);
    setTimeout(() => {
      connected = true;
    }, 500);
    const res = (await client.callTool({
      name: "wait_for_reconnect",
      arguments: { timeoutSec: 5 },
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(res.content[0].text);
    expect(payload.connected).toBe(true);
    // The 500 ms timer starts before the call does, so the measured wait can
    // land a little under 500 ms; it only has to show a real wait.
    expect(payload.waitedMs).toBeGreaterThanOrEqual(400);
    expect(payload.waitedMs).toBeLessThan(1500);
  });

  it("returns fast with the legacy version when an old server holds the plugin", async () => {
    const legacy: Server = createServer((_req, res) => {
      res.end(
        JSON.stringify({
          version: 1,
          pid: 5,
          port: 9802,
          serverVersion: "0.5.0",
          pluginConnected: true,
        })
      );
    });
    await new Promise<void>((r) => legacy.listen(9802, "127.0.0.1", () => r()));
    try {
      const server = createPluginOSServer(
        makeBridge(() => false),
        ...testSession(),
        {
          diagnose: () =>
            diagnose({
              portRange: [9802, 9805],
              controlPort: 9806,
              psOutput: "",
              currentVersion: "1.0.0",
            }),
        }
      );
      const [c, s] = InMemoryTransport.createLinkedPair();
      await server.connect(s);
      const client = new Client({ name: "t", version: "1" });
      await client.connect(c);
      const started = Date.now();
      const res = (await client.callTool({
        name: "wait_for_reconnect",
        arguments: { timeoutSec: 30 },
      })) as ToolResult;
      expect(Date.now() - started).toBeLessThan(1000);
      const payload = JSON.parse(res.content[0].text);
      expect(payload.connected).toBe(false);
      expect(payload.reason).toContain("0.5.0");
      expect(payload.advice.join(" ")).toContain("npx pluginos doctor");
    } finally {
      await new Promise<void>((r) => legacy.close(() => r()));
    }
  });

  it("keeps waiting when a legacy server's plugin state is unknown, and attaches advice", async () => {
    const legacy: Server = createServer((_req, res) => {
      res.end(JSON.stringify({ version: 1, pid: 5, port: 9803, serverVersion: "0.5.0" }));
    });
    await new Promise<void>((r) => legacy.listen(9803, "127.0.0.1", () => r()));
    try {
      const server = createPluginOSServer(
        makeBridge(() => false),
        ...testSession(),
        {
          diagnose: () =>
            diagnose({
              portRange: [9803, 9805],
              controlPort: 9806,
              psOutput: "",
              currentVersion: "1.0.0",
            }),
        }
      );
      const [c, s] = InMemoryTransport.createLinkedPair();
      await server.connect(s);
      const client = new Client({ name: "t", version: "1" });
      await client.connect(c);
      const res = (await client.callTool({
        name: "wait_for_reconnect",
        arguments: { timeoutSec: 1 },
      })) as ToolResult;
      const payload = JSON.parse(res.content[0].text);
      expect(payload.waitedMs).toBeGreaterThanOrEqual(1000);
      expect(payload.reason).toBeUndefined();
      expect(payload.advice.join(" ")).toContain("npx pluginos doctor");
    } finally {
      await new Promise<void>((r) => legacy.close(() => r()));
    }
  });
});
