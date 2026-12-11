import { describe, it, expect, vi } from "vitest";
import type { IPluginBridge } from "@pluginos/shared";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

function testSession() {
  const registry = new SessionRegistry();
  return [registry.create("test"), registry] as const;
}

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function createMockBridge(reply: Record<string, unknown>): IPluginBridge {
  return {
    sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
      id: "test",
      type: "result",
      success: true,
      ...reply,
    } as never),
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
        editorType: "figma",
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
      },
    ]),
    isConnected: vi.fn<IPluginBridge["isConnected"]>().mockReturnValue(true),
  };
}

async function setupClient(bridge: IPluginBridge) {
  const server = createPluginOSServer(bridge, ...testSession());
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return client;
}

describe("execute_figma journal meta (Ruling 17)", () => {
  it("puts journal_entry and _hint beside result and lint; result passes through untouched", async () => {
    const client = await setupClient(
      createMockBridge({
        result: "1:23",
        meta: { journal_entry: "s1/4", _hint: "Some changes are not journaled — x" },
      })
    );
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return figma.createFrame().id;" },
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(res.content[0].text);
    expect(payload.result).toBe("1:23");
    expect(payload.journal_entry).toBe("s1/4");
    expect(payload._hint).toBe("Some changes are not journaled — x");
    expect(Array.isArray(payload.lint)).toBe(true);
  });

  it("keeps a result's own journal_entry key inside result", async () => {
    const client = await setupClient(
      createMockBridge({ result: { journal_entry: "mine" }, meta: { journal_error: "view-only" } })
    );
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return {};" },
    })) as ToolResult;
    const payload = JSON.parse(res.content[0].text);
    expect(payload.result).toEqual({ journal_entry: "mine" });
    expect(payload.journal_error).toBe("view-only");
    expect(payload.journal_entry).toBeUndefined();
  });

  it("adds no journal fields when the plugin sends no meta", async () => {
    const client = await setupClient(createMockBridge({ result: 42 }));
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 42;" },
    })) as ToolResult;
    const payload = JSON.parse(res.content[0].text);
    expect(payload.result).toBe(42);
    expect("journal_entry" in payload || "_hint" in payload || "journal_error" in payload).toBe(
      false
    );
  });

  it("ignores meta keys other than the journal fields", async () => {
    const client = await setupClient(
      createMockBridge({ result: 1, meta: { journal_entry: "s1/1", lint: "spoof" } })
    );
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1;" },
    })) as ToolResult;
    const payload = JSON.parse(res.content[0].text);
    expect(Array.isArray(payload.lint)).toBe(true);
    expect(payload.journal_entry).toBe("s1/1");
  });

  it("forwards a string _note beside result and keeps lint", async () => {
    const client = await setupClient(
      createMockBridge({ result: 1, meta: { _note: "no checkpoint (saving a version failed)" } })
    );
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1;" },
    })) as ToolResult;
    const payload = JSON.parse(res.content[0].text);
    expect(payload.result).toBe(1);
    expect(payload._note).toBe("no checkpoint (saving a version failed)");
    expect(Array.isArray(payload.lint)).toBe(true);
  });
});
