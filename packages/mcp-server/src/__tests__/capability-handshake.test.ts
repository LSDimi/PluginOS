import { describe, it, expect, vi } from "vitest";
import type { FileInfo, IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";

// Ruling 31: the plugin advertises features ["safe-writes"]. A plugin without
// it (pre-1.0-beta.3) ignores readOnly, so the server refuses readOnly
// execute_figma there instead of running the code with writes allowed.

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function file(fileId: string, fileName: string, features: string[], at = 1): FileInfo {
  return {
    fileId,
    fileName,
    currentPage: "Page 1",
    editorType: "figma",
    background: false,
    stale: false,
    lastUserActivityAt: at,
    targetedBy: [],
    features,
  };
}

function bridgeWith(files: FileInfo[]): IPluginBridge {
  return {
    sendAndWait: vi
      .fn<IPluginBridge["sendAndWait"]>()
      .mockResolvedValue({ id: "t", type: "result", success: true, result: 1 }),
    getStatus: vi.fn<IPluginBridge["getStatus"]>(() => ({
      connected: true,
      fileId: files[0].fileId,
      fileName: files[0].fileName,
      currentPage: "Page 1",
      port: 9900,
      connectedFiles: files.length,
      rest: "not_configured",
    })),
    listFiles: vi.fn(() => files),
    isConnected: vi.fn(() => true),
  };
}

async function connect(bridge: IPluginBridge) {
  const registry = new SessionRegistry();
  const server = createPluginOSServer(bridge, registry.create("Claude"), registry);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: "t", version: "1.0.0" });
  await client.connect(ct);
  return client;
}

const call = async (client: Client, name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as ToolResult;

describe("capability handshake (Ruling 31)", () => {
  it("refuses readOnly execute_figma against a plugin without safe-writes; nothing is sent", async () => {
    const bridge = bridgeWith([file("old", "Old plugin file", [])]);
    const client = await connect(bridge);
    const r = await call(client, "execute_figma", { code: "return 1", readOnly: true });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(
      /^PLUGINOS_READ_ONLY unavailable: update the PluginOS bridge plugin \(re-run `npx pluginos install` or re-import the plugin\)/
    );
    expect(r.content[0].text).toContain("Old plugin file");
    expect(bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("runs readOnly execute_figma when the plugin has safe-writes", async () => {
    const bridge = bridgeWith([file("new", "New", ["safe-writes"])]);
    const client = await connect(bridge);
    const r = await call(client, "execute_figma", { code: "return 1", readOnly: true });
    expect(r.isError).toBeFalsy();
    expect(bridge.sendAndWait).toHaveBeenCalledTimes(1);
  });

  it("get_status shows which connected files run a plugin without safe-writes", async () => {
    const bridge = bridgeWith([
      file("new", "New", ["safe-writes"], 2),
      file("old", "Old plugin file", [], 1),
    ]);
    const client = await connect(bridge);
    const status = JSON.parse((await call(client, "get_status", {})).content[0].text);
    expect(status.pluginUpdateNeeded).toEqual([
      { fileId: "old", fileName: "Old plugin file", missing: ["safe-writes"] },
    ]);
    expect(status._hint).toMatch(/update the PluginOS bridge plugin/);
  });

  it("get_status has no mismatch field when every plugin is current", async () => {
    const bridge = bridgeWith([file("new", "New", ["safe-writes"])]);
    const client = await connect(bridge);
    const status = JSON.parse((await call(client, "get_status", {})).content[0].text);
    expect(status.pluginUpdateNeeded).toBeUndefined();
  });
});

describe("known error codes lead the tool text", () => {
  it("run_operation: an error starting with PLUGINOS_FOCUS_GUARD is passed through first", async () => {
    const bridge = bridgeWith([file("new", "New", ["safe-writes"])]);
    vi.mocked(bridge.sendAndWait).mockResolvedValue({
      id: "t",
      type: "result",
      success: false,
      error: "PLUGINOS_FOCUS_GUARD: figma.viewport.center moves the user's view; x",
    });
    const client = await connect(bridge);
    const r = await call(client, "run_operation", { name: "move_node", params: {} });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^PLUGINOS_FOCUS_GUARD: figma\.viewport\.center/);
  });

  it("run_operation: other errors keep the Operation '…' failed prefix", async () => {
    const bridge = bridgeWith([file("new", "New", ["safe-writes"])]);
    vi.mocked(bridge.sendAndWait).mockResolvedValue({
      id: "t",
      type: "result",
      success: false,
      error: "boom",
    });
    const client = await connect(bridge);
    const r = await call(client, "run_operation", { name: "move_node", params: {} });
    expect(r.content[0].text).toBe("Operation 'move_node' failed: boom");
  });
});
