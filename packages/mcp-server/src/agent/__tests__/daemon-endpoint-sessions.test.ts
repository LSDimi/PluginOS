import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createServer, type Server } from "node:http";
import WebSocket from "ws";
import type { FileInfo, IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UpgradeRouter } from "../upgrade-router.js";
import { AgentEndpoint } from "../daemon-endpoint.js";
import { WsJsonRpcTransport } from "../ws-json-rpc-transport.js";
import { createAgentHello, createSessionLabelUpdate, parseAgentMessage } from "../protocol.js";
import { SessionRegistry } from "../../sessions/session-registry.js";

const PORT = 9760;

function file(fileId: string, fileName: string): FileInfo {
  return {
    fileId,
    fileName,
    currentPage: "P",
    editorType: "figma",
    background: false,
    stale: false,
    lastUserActivityAt: 1,
    targetedBy: [],
  };
}

function mockBridge(): IPluginBridge {
  return {
    sendAndWait: vi.fn().mockResolvedValue({ id: "t", type: "result", success: true, result: {} }),
    getStatus: vi.fn().mockReturnValue({
      connected: true,
      fileKey: null,
      fileName: null,
      currentPage: null,
      port: PORT,
      connectedFiles: 2,
      rest: null,
    }),
    listFiles: vi.fn().mockReturnValue([file("X", "Design System"), file("Y", "Marketing")]),
    isConnected: vi.fn().mockReturnValue(true),
  };
}

async function attach(
  sessionId?: string,
  label?: string
): Promise<{ ws: WebSocket; client: Client }> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/agent`);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const reply = new Promise<void>((resolve, reject) => {
    ws.once("message", (data) =>
      parseAgentMessage(data.toString())?.type === "DAEMON_HELLO"
        ? resolve()
        : reject(new Error("bad hello"))
    );
  });
  ws.send(JSON.stringify(createAgentHello("1.0.0", label, sessionId)));
  await reply;
  const client = new Client({ name: "shim", version: "1.0.0" });
  await client.connect(new WsJsonRpcTransport(ws));
  return { ws, client };
}

function text(res: unknown): string {
  return (res as { content: Array<{ text: string }> }).content[0].text;
}

describe("AgentEndpoint sessions", () => {
  let httpServer: Server;
  let endpoint: AgentEndpoint;
  let bridge: IPluginBridge;
  let registry: SessionRegistry;

  beforeEach(async () => {
    httpServer = createServer();
    const router = new UpgradeRouter(httpServer);
    bridge = mockBridge();
    registry = new SessionRegistry();
    endpoint = new AgentEndpoint(bridge, "1.0.0", registry);
    endpoint.register(router);
    await new Promise<void>((r) => httpServer.listen(PORT, "127.0.0.1", r));
  });

  afterEach(async () => {
    await endpoint.close();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });

  it("an imported (handed-over) session keeps its targetFileId when its shim re-attaches", async () => {
    registry.import([{ sessionId: "shim-1", label: "Claude (Steve)", targetFileId: "X" }]);
    const { client } = await attach("shim-1", "Claude (Steve)");

    const listed = JSON.parse(text(await client.callTool({ name: "list_files", arguments: {} })));
    expect(listed.target).toBe("X");

    await client.callTool({ name: "execute_figma", arguments: { code: "return 1" } });
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![2]).toBe("X");
    await client.close();
  });

  it("each agent socket gets its own session, removed when it leaves", async () => {
    const a = await attach(undefined, "A");
    const b = await attach(undefined, "B");
    await a.client.callTool({ name: "list_files", arguments: { use: "X" } });
    await b.client.callTool({ name: "list_files", arguments: { use: "Y" } });
    expect(registry.targetsOf("X")).toEqual(["A"]);
    expect(registry.targetsOf("Y")).toEqual(["B"]);

    await a.client.close();
    await vi.waitFor(() => expect(registry.targetsOf("X")).toEqual([]));
    expect(registry.targetsOf("Y")).toEqual(["B"]);
    await b.client.close();
  });

  it("SESSION_LABEL updates the label and the elicitation capability", async () => {
    const { ws, client } = await attach("shim-2");
    ws.send(JSON.stringify(createSessionLabelUpdate("Claude Code", true)));
    await vi.waitFor(() => expect(registry.get("shim-2")?.label).toBe("Claude Code"));
    expect(registry.get("shim-2")?.clientSupportsElicitation).toBe(true);
    const status = JSON.parse(text(await client.callTool({ name: "get_status", arguments: {} })));
    expect(status.session.label).toBe("Claude Code");
    await client.close();
  });
});
