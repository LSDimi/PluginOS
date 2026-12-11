import { describe, it, expect, vi } from "vitest";
import type { IPluginBridge } from "@pluginos/shared";
import { createPluginOSServer, UPDATE_PLUGIN_TEXT } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

// A beta.3 plugin (no "progress" feature) does not know overview/screenshot:
// its "Unknown operation" must tell the agent to update the plugin.

function bridge(features: string[]): IPluginBridge {
  return {
    sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
      id: "t",
      type: "result",
      success: false,
      error: "Unknown operation: 'overview'",
    } as never),
    getStatus: vi.fn<IPluginBridge["getStatus"]>().mockReturnValue({
      connected: true,
      fileId: "f",
      fileName: "Mock File",
      currentPage: "Page 1",
      port: 9500,
      connectedFiles: 1,
      rest: "not_configured",
    }),
    listFiles: vi.fn<IPluginBridge["listFiles"]>().mockReturnValue([
      {
        fileId: "f",
        fileName: "Mock File",
        currentPage: "Page 1",
        editorType: "figma",
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
        features,
      },
    ]),
    isConnected: vi.fn<IPluginBridge["isConnected"]>().mockReturnValue(true),
  };
}

async function call(features: string[]) {
  const registry = new SessionRegistry();
  const server = createPluginOSServer(bridge(features), registry.create("test"), registry);
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return (await client.callTool({
    name: "run_operation",
    arguments: { name: "overview", params: {} },
  })) as any;
}

describe("unknown operation from an old plugin", () => {
  it("without the progress feature: points to the plugin update", async () => {
    const res = await call([]);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(UPDATE_PLUGIN_TEXT);
    expect(res.content[0].text).toContain("overview");
  });

  it("with the progress feature: the plain unknown-operation error", async () => {
    const res = await call(["progress"]);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("Operation 'overview' failed: Unknown operation: 'overview'");
  });
});
