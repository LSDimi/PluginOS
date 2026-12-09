import { describe, it, expect, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../../server.js";
import { blockedMessage, createShimServer } from "../passthrough-server.js";
import type { RoleDecision } from "../../role.js";
import type { IPluginBridge } from "@pluginos/shared";

function mockBridge(): IPluginBridge {
  return {
    sendAndWait: vi.fn().mockResolvedValue({
      id: "t",
      type: "result",
      success: true,
      result: [{ name: "lint_styles", description: "Lint", category: "lint" }],
    }),
    getStatus: vi.fn().mockReturnValue({
      connected: true,
      fileKey: "f",
      fileName: "F",
      currentPage: "P",
      port: 9500,
      connectedFiles: 1,
      rest: null,
    }),
    listFiles: vi.fn().mockReturnValue([]),
    isConnected: vi.fn().mockReturnValue(true),
  };
}

/** Wire a real PluginOS server as the "daemon" behind an in-memory link. */
async function daemonClient(): Promise<Client> {
  const daemon = createPluginOSServer(mockBridge(), { getAgentCount: () => 1 });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await daemon.connect(st);
  const client = new Client({ name: "link", version: "0.7.0" });
  await client.connect(ct);
  return client;
}

async function shimFacingClient(
  waitForLink: () => Promise<Client | null>,
  getBlockedReason?: () => RoleDecision | null
) {
  const shim = createShimServer(waitForLink, "0.7.0", getBlockedReason);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await shim.connect(st);
  const front = new Client({ name: "claude", version: "1.0.0" });
  await front.connect(ct);
  return front;
}

describe("createShimServer", () => {
  it("forwards tools/list to the daemon", async () => {
    const link = await daemonClient();
    const front = await shimFacingClient(async () => link);
    const tools = await front.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("run_operation");
    expect(tools.tools.map((t) => t.name)).toContain("wait_for_reconnect");
  });

  it("forwards tools/call results verbatim, including isError", async () => {
    const link = await daemonClient();
    const front = await shimFacingClient(async () => link);
    const ok = (await front.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse(ok.content[0].text).attachedAgents).toBe(1);
  });

  it("returns an isError result (not a protocol error) when no link arrives", async () => {
    const front = await shimFacingClient(async () => null);
    const result = (await front.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("daemon");
  });

  it("returns an isError result (not a protocol error) when the link dies mid-call", async () => {
    const badLink = {
      callTool: () => Promise.reject(new Error("Connection closed")),
    } as unknown as Client;
    const front = await shimFacingClient(async () => badLink);
    // Must RESOLVE with an isError result — a rejection here would mean the
    // shim surfaced a JSON-RPC protocol error instead of absorbing the churn.
    const result = (await front.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("daemon");
    expect(result.content[0].text).toContain("Connection closed");
  });

  it("names the foreign control port and doctor instead of inviting a retry", async () => {
    const front = await shimFacingClient(
      async () => null,
      () => ({ mode: "foreign", port: 9742 })
    );
    const result = (await front.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(
      "PluginOS control port 9742 is held by a non-PluginOS process; run `npx pluginos doctor`."
    );
    await expect(front.listTools()).rejects.toThrow(/npx pluginos doctor/);
  });

  it("names the other protocol and package version when incompatible", async () => {
    const front = await shimFacingClient(
      async () => null,
      () => ({
        mode: "incompatible",
        info: {
          product: "pluginos",
          protocol: 2,
          role: "daemon",
          packageVersion: "2.1.0",
          startedAt: 1,
          pluginPort: 9500,
          controlPort: 9742,
        },
      })
    );
    const result = (await front.callTool({ name: "get_status", arguments: {} })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    const text = result.content[0].text;
    expect(text).toContain("9742");
    expect(text).toContain("PluginOS 2.1.0");
    expect(text).toContain("protocol 2");
    expect(text).toContain("npx pluginos doctor");
    expect(text).not.toMatch(/retry|restart/i);
  });

  it("blockedMessage never suggests killing or freeing anything", () => {
    const texts = [
      blockedMessage({ mode: "foreign", port: 9499 }),
      blockedMessage({
        mode: "incompatible",
        info: {
          product: "pluginos",
          protocol: 2,
          role: "daemon",
          packageVersion: "2.0.0",
          startedAt: 1,
          pluginPort: null,
          controlPort: 9499,
        },
      }),
    ];
    for (const t of texts) expect(t).not.toMatch(/kill|free it|terminate|stop the/i);
    expect(blockedMessage(null)).toBeNull();
    expect(blockedMessage({ mode: "host" })).toBeNull();
  });
});
