import { describe, it, expect, vi } from "vitest";
import type { IPluginBridge } from "@pluginos/shared";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import type { Diagnosis } from "../diagnose/scan.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

type ToolResult = { content: Array<{ type: string; text: string }> };

const DIAG: Diagnosis = {
  daemon: null,
  legacyServers: [{ port: 9500, serverVersion: "0.5.0", pluginConnected: null }],
  processes: [],
  advice: ["Steve runs PluginOS 0.5.0 from its installed extension. Run: npx pluginos doctor"],
};

async function setup(connected: boolean, diagnose: () => Promise<Diagnosis>) {
  const bridge = {
    sendAndWait: vi.fn(),
    getStatus: vi.fn().mockReturnValue({ connected }),
    listFiles: vi.fn().mockReturnValue([]),
    isConnected: vi.fn(() => connected),
  } as unknown as IPluginBridge;
  const registry = new SessionRegistry();
  const server = createPluginOSServer(bridge, registry.create("t"), registry, { diagnose });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return client;
}

describe("diagnosis in tool results", () => {
  it("get_status adds diagnosis when no file is connected, and warns only once", async () => {
    const client = await setup(false, async () => DIAG);
    const first = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    const p1 = JSON.parse(first.content[0].text);
    expect(p1.diagnosis.legacyServers[0].serverVersion).toBe("0.5.0");
    expect(p1.diagnosis.advice).toEqual(DIAG.advice);
    expect(p1._warning).toContain("npx pluginos doctor");
    const second = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    expect(JSON.parse(second.content[0].text)._warning).toBeUndefined();
  });

  it("omits diagnosis when connected and when advice is empty", async () => {
    const client = await setup(true, async () => ({ ...DIAG, advice: [] }));
    const r = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    const p = JSON.parse(r.content[0].text);
    expect(p.diagnosis).toBeUndefined();
    expect(p._warning).toBeUndefined();
  });
});
