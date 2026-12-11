import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";

const pkgVersion: string = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8")
).version;

function mockBridge(): IPluginBridge {
  return {
    sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
      id: "t",
      type: "result",
      success: true,
      result: { ok: 1 },
    }),
    getStatus: vi.fn<IPluginBridge["getStatus"]>().mockReturnValue({
      connected: true,
      fileId: "f1",
      fileName: "File",
      currentPage: "Page 1",
      port: 9500,
      connectedFiles: 1,
      rest: "not_configured",
    }),
    listFiles: vi.fn<IPluginBridge["listFiles"]>().mockReturnValue([
      {
        fileId: "f1",
        fileName: "File",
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
  };
}

async function connect() {
  const registry = new SessionRegistry();
  const session = registry.create("Test client");
  const server = createPluginOSServer(mockBridge(), session, registry);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: "c", version: "1.0.0" });
  await client.connect(ct);
  return client;
}

describe("tool surface", () => {
  it("lists exactly the six tools, each with annotations and an object outputSchema", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "execute_figma",
        "get_status",
        "list_files",
        "list_operations",
        "run_operation",
        "wait_for_reconnect",
      ].sort()
    );
    for (const t of tools) {
      expect(t.annotations, t.name).toBeDefined();
      expect(t.outputSchema?.type, t.name).toBe("object");
    }
  });

  it("marks read-only tools", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    for (const n of ["get_status", "list_files", "list_operations", "wait_for_reconnect"]) {
      expect(tools.find((t) => t.name === n)?.annotations?.readOnlyHint, n).toBe(true);
    }
  });

  it("marks run_operation and execute_figma as destructive, closed-world", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    for (const n of ["run_operation", "execute_figma"]) {
      const a = tools.find((t) => t.name === n)?.annotations;
      expect(a?.readOnlyHint, n).toBe(false);
      expect(a?.destructiveHint, n).toBe(true);
      expect(a?.openWorldHint, n).toBe(false);
    }
  });

  it("get_status returns structuredContent mirrored by compact text", async () => {
    const client = await connect();
    const r = (await client.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ type: string; text: string }>;
      structuredContent?: unknown;
    };
    expect(r.structuredContent).toEqual(JSON.parse(r.content[0].text));
    expect(r.content[0].text).not.toContain("\n  ");
  });

  it("reports the package version as server version", async () => {
    const client = await connect();
    expect(client.getServerVersion()?.version).toBe(pkgVersion);
  });

  it("execute_figma returns preludeVersion equal to the package version", async () => {
    const client = await connect();
    const r = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    })) as { structuredContent?: { preludeVersion?: string } };
    expect(r.structuredContent?.preludeVersion).toBe(pkgVersion);
  });
});
