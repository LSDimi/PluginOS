import { describe, it, expect, vi } from "vitest";
import type { FileInfo, IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function file(fileId: string, fileName: string, lastUserActivityAt: number, background = false) {
  return {
    fileId,
    fileName,
    currentPage: "Page 1",
    editorType: "figma",
    background,
    stale: false,
    lastUserActivityAt,
    targetedBy: [],
  } as FileInfo;
}

function bridgeWith(files: FileInfo[]): IPluginBridge {
  return {
    sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
      id: "t",
      type: "result",
      success: true,
      result: { revealed: 1, page: "Page 1" },
    }),
    getStatus: vi.fn(() => ({
      connected: true,
      fileId: files[0].fileId,
      fileName: files[0].fileName,
      currentPage: "Page 1",
      port: 9900,
      connectedFiles: files.length,
      rest: "not_configured" as const,
    })),
    listFiles: vi.fn(() => files),
    isConnected: vi.fn(() => true),
    connectionId: (id: string) => files.findIndex((f) => f.fileId === id) + 1 || null,
  };
}

async function reveal(bridge: IPluginBridge, use: string) {
  const registry = new SessionRegistry();
  const session = registry.create("Claude");
  const server = createPluginOSServer(bridge, session, registry, { targetWaitMs: 100 });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: "Claude", version: "1.0.0" });
  await client.connect(ct);
  await client.callTool({ name: "list_files", arguments: { use } });
  return (await client.callTool({
    name: "run_operation",
    arguments: { name: "reveal", params: { node_ids: ["1:1"] } },
  })) as ToolResult;
}

describe("reveal gate", () => {
  it("refuses when the target is not the file the user is in", async () => {
    const bridge = bridgeWith([file("old", "Old file", 100), file("new", "New file", 200)]);
    const r = await reveal(bridge, "old");
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('REVEAL_NOT_ACTIVE_FILE: the user is in "New file"');
    expect(bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("refuses when the target is in the background", async () => {
    const bridge = bridgeWith([file("a", "A file", 300, true), file("b", "B file", 200)]);
    const r = await reveal(bridge, "a");
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("REVEAL_NOT_ACTIVE_FILE");
    expect(bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("a background file with newer activity does not block the visible target", async () => {
    const bridge = bridgeWith([file("bg", "Background file", 500, true), file("me", "Mine", 200)]);
    const r = await reveal(bridge, "me");
    expect(r.isError).toBeFalsy();
    expect(bridge.sendAndWait).toHaveBeenCalledTimes(1);
  });

  it("a background target is refused without naming itself as where the user is", async () => {
    const bridge = bridgeWith([file("me", "Mine", 500, true), file("bg2", "Other bg", 100, true)]);
    const r = await reveal(bridge, "me");
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('REVEAL_NOT_ACTIVE_FILE: the user is in "another file"');
    expect(r.content[0].text).not.toContain("Mine");
    expect(bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("sends when the target is the newest and visible", async () => {
    const bridge = bridgeWith([file("old", "Old file", 100), file("new", "New file", 200)]);
    const r = await reveal(bridge, "new");
    expect(r.isError).toBeFalsy();
    expect(bridge.sendAndWait).toHaveBeenCalledTimes(1);
  });
});
