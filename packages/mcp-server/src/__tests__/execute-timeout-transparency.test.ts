import { describe, it, expect, vi } from "vitest";
import { CHECKPOINT_WAIT_MS, IDLE_TIMEOUT_MS, type IPluginBridge } from "@pluginos/shared";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

function testSession() {
  const registry = new SessionRegistry();
  return [registry.create("test"), registry] as const;
}

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function createMockBridge(overrides?: Partial<IPluginBridge>): IPluginBridge {
  return {
    sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
      id: "test",
      type: "result",
      success: true,
      result: [],
    }),
    getStatus: vi.fn<IPluginBridge["getStatus"]>().mockReturnValue({
      connected: true,
      fileId: "mock-file",
      fileName: "Mock File",
      currentPage: "Page 1",
      port: 9500,
      connectedFiles: 1,
      rest: "not_configured",
    }),
    listFiles: vi.fn<IPluginBridge["listFiles"]>().mockReturnValue([
      {
        fileId: "mock-file",
        fileName: "Mock File",
        currentPage: "Page 1",
        editorType: "figma" as const,
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
        features: ["safe-writes"],
      },
    ]),
    isConnected: vi.fn<IPluginBridge["isConnected"]>().mockReturnValue(true),
    ...overrides,
  };
}

async function setupClientServer(bridge: IPluginBridge) {
  const server = createPluginOSServer(bridge, ...testSession());
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client, clientTransport, serverTransport };
}

describe("execute_figma timeout transparency (F3)", () => {
  it("includes requestedTimeout in success payload", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({ id: "t", type: "result", success: true, result: 7 }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 7", timeout: 3000 },
    })) as ToolResult;
    expect(JSON.parse(res.content[0].text).requestedTimeout).toBe(3000);
    await clientTransport.close();
    await serverTransport.close();
  });

  it("names the requested timeout in failure text", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: false,
        error: "Execution timed out after 3000ms",
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "while(true){}", timeout: 3000 },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("(requestedTimeout: 3000ms)");
    await clientTransport.close();
    await serverTransport.close();
  });
});

describe("checkpoint allowance in the dispatch timeout (Ruling 30)", () => {
  async function timeoutOf(tool: string, args: Record<string, unknown>): Promise<number> {
    const sendAndWait = vi
      .fn()
      .mockResolvedValue({ id: "t", type: "result", success: true, result: {} });
    const bridge = createMockBridge({ sendAndWait });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);
    await client.callTool({ name: tool, arguments: args });
    await clientTransport.close();
    await serverTransport.close();
    return sendAndWait.mock.calls[0][1] as number;
  }

  it("execute_figma's idle window is max(IDLE_TIMEOUT_MS, timeout + 2000 + CHECKPOINT_WAIT_MS for a write)", async () => {
    // With the 30 s script cap, timeout + 2000 + CHECKPOINT_WAIT_MS never exceeds 60 s.
    expect(await timeoutOf("execute_figma", { code: "return 1", timeout: 3000 })).toBe(
      Math.max(IDLE_TIMEOUT_MS, 3000 + 2000 + CHECKPOINT_WAIT_MS)
    );
    expect(await timeoutOf("execute_figma", { code: "return 1", timeout: 3000 })).toBe(
      IDLE_TIMEOUT_MS
    );
  });

  it("a 90 s execute_figma gets an idle window above 60 s (Ruling R2)", async () => {
    // Unit level: the window handed to the bridge, no real waiting.
    const write = await timeoutOf("execute_figma", { code: "return 1", timeout: 90_000 });
    expect(write).toBe(90_000 + 2000 + CHECKPOINT_WAIT_MS);
    const read = await timeoutOf("execute_figma", {
      code: "return 1",
      timeout: 90_000,
      readOnly: true,
    });
    expect(read).toBe(92_000);
    expect(read).toBeGreaterThan(IDLE_TIMEOUT_MS);
  });

  it("run_operation and execute_figma always pass the bridge an onProgress (Ruling R10)", async () => {
    for (const [tool, args] of [
      ["run_operation", { name: "lint_styles", params: {} }],
      ["execute_figma", { code: "return 1", readOnly: true }],
    ] as const) {
      const sendAndWait = vi
        .fn()
        .mockResolvedValue({ id: "t", type: "result", success: true, result: {} });
      const bridge = createMockBridge({ sendAndWait });
      const { client, clientTransport, serverTransport } = await setupClientServer(bridge);
      await client.callTool({ name: tool, arguments: args });
      await clientTransport.close();
      await serverTransport.close();
      expect(typeof sendAndWait.mock.calls[0][5]).toBe("function");
    }
  });

  it("a readOnly execute_figma takes no checkpoint, so no allowance", async () => {
    expect(
      await timeoutOf("execute_figma", { code: "return 1", timeout: 3000, readOnly: true })
    ).toBe(IDLE_TIMEOUT_MS);
  });

  it("a write run_operation gets IDLE_TIMEOUT_MS + CHECKPOINT_WAIT_MS; a read IDLE_TIMEOUT_MS", async () => {
    expect(
      await timeoutOf("run_operation", { name: "move_node", params: { node_ids: ["1:2"], x: 1 } })
    ).toBe(IDLE_TIMEOUT_MS + CHECKPOINT_WAIT_MS);
    expect(await timeoutOf("run_operation", { name: "lint_styles", params: {} })).toBe(
      IDLE_TIMEOUT_MS
    );
  });
});
