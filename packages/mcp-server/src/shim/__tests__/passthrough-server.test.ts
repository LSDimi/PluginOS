import { describe, it, expect, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../../server.js";
import { blockedMessage, createShimServer } from "../passthrough-server.js";
import type { RoleDecision } from "../../role.js";
import type { FileInfo, IPluginBridge } from "@pluginos/shared";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { SessionRegistry } from "../../sessions/session-registry.js";
import { createLinkClient } from "../daemon-link.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";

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
      fileId: "f",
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
  const registry = new SessionRegistry();
  const daemon = createPluginOSServer(mockBridge(), registry.create("link"), registry, {
    getAgentCount: () => 1,
  });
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
  it("initialize result carries the server instructions", async () => {
    const { SERVER_INSTRUCTIONS } = await import("../../instructions.js");
    const front = await shimFacingClient(async () => null);
    expect(front.getInstructions()).toBe(SERVER_INSTRUCTIONS);
  });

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
    // The call may already have run (a write may have landed): no blind retry.
    expect(result.content[0].text).toContain("the call may have run");
    expect(result.content[0].text).toContain("check the file before retrying");
    expect(result.content[0].text).not.toContain("retry this call");
  });

  it("passes the agent's cancel signal to the daemon link", async () => {
    let opts: RequestOptions | undefined;
    const fakeLink = {
      callTool: (_p: unknown, _s: unknown, o: RequestOptions) => {
        opts = o;
        return new Promise(() => {});
      },
    } as unknown as Client;
    const front = await shimFacingClient(async () => fakeLink);
    const ac = new AbortController();
    const call = front.callTool({ name: "get_status", arguments: {} }, undefined, {
      signal: ac.signal,
    });
    await vi.waitFor(() => expect(opts).toBeDefined());
    expect(opts!.signal?.aborted).toBe(false);
    expect(opts!.onprogress).toBeUndefined();
    ac.abort();
    await expect(call).rejects.toThrow();
    await vi.waitFor(() => expect(opts!.signal?.aborted).toBe(true));
  });

  it("re-sends daemon progress under the agent's own token, resetting the forward timeout", async () => {
    let opts: RequestOptions | undefined;
    let finish!: (v: unknown) => void;
    const fakeLink = {
      callTool: (_p: unknown, _s: unknown, o: RequestOptions) => {
        opts = o;
        return new Promise((r) => (finish = r));
      },
    } as unknown as Client;
    const front = await shimFacingClient(async () => fakeLink);
    const seen: unknown[] = [];
    const call = front.callTool({ name: "get_status", arguments: {} }, undefined, {
      onprogress: (p) => seen.push(p),
    });
    await vi.waitFor(() => expect(opts).toBeDefined());
    expect(opts!.resetTimeoutOnProgress).toBe(true);
    opts!.onprogress!({ progress: 2, total: 4, message: "half" });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual({ progress: 2, total: 4, message: "half" });
    finish({ content: [{ type: "text", text: "{}" }] });
    await call;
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

describe("elicitation passthrough", () => {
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

  it("forwards the daemon's elicitation/create through the shim to the real client", async () => {
    const bridge = mockBridge();
    vi.mocked(bridge.listFiles).mockReturnValue([file("id-a", "A"), file("id-b", "B")]);
    const registry = new SessionRegistry();
    const session = registry.create("Claude (Steve)");
    session.clientSupportsElicitation = true;
    const daemon = createPluginOSServer(bridge, session, registry);
    const [dct, dst] = InMemoryTransport.createLinkedPair();
    await daemon.connect(dst);

    let shim: Server | null = null;
    const link = createLinkClient("0.7.0", (params) => shim!.elicitInput(params));
    await link.connect(dct);

    shim = createShimServer(async () => link, "0.7.0");
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await shim.connect(st);
    const front = new Client(
      { name: "claude-ai", version: "1.0.0" },
      { capabilities: { elicitation: {} } }
    );
    const asked: string[] = [];
    front.setRequestHandler(ElicitRequestSchema, async (req) => {
      asked.push(req.params.message);
      return { action: "accept", content: { file: "B" } };
    });
    await front.connect(ct);

    const res = (await front.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    })) as { isError?: boolean };
    expect(res.isError).toBeFalsy();
    expect(asked[0]).toContain("Claude (Steve)");
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![2]).toBe("id-b");
  });
});
