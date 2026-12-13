import { describe, it, expect, vi } from "vitest";
import {
  CHECKPOINT_WAIT_MS,
  IDLE_TIMEOUT_MS,
  type FileInfo,
  type IPluginBridge,
} from "@pluginos/shared";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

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

async function setupClientServer(bridge: IPluginBridge, registry = new SessionRegistry()) {
  const session = registry.create("Test client");
  const server = createPluginOSServer(bridge, session, registry);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client, clientTransport, serverTransport, session };
}

function mockFile(fileId: string, fileName: string, lastUserActivityAt: number): FileInfo {
  return {
    fileId,
    fileName,
    currentPage: "Page 1",
    editorType: "figma",
    background: false,
    stale: false,
    lastUserActivityAt,
    targetedBy: [],
  };
}

const FILE_A = mockFile("id-a", "A", 200);
const FILE_B = mockFile("id-b", "B", 100);

function twoFileBridge(): IPluginBridge {
  return createMockBridge({ listFiles: vi.fn().mockReturnValue([FILE_A, FILE_B]) });
}

async function setupClientServerWithOpts(
  bridge: IPluginBridge,
  opts: { getAgentCount?: () => number }
) {
  const registry = new SessionRegistry();
  const server = createPluginOSServer(bridge, registry.create("Test client"), registry, opts);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
}

// ─── list_operations ────────────────────────────────────────────────

describe("list_operations tool", () => {
  it("returns operations on success", async () => {
    const ops = [
      { name: "lint_styles", description: "Lint styles", category: "lint" },
      { name: "check_contrast", description: "Check contrast", category: "accessibility" },
    ];
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: true,
        result: ops,
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "list_operations",
      arguments: {},
    })) as ToolResult;
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.operations).toEqual(ops);
    expect(parsed.total).toBe(2);
    expect(result.isError).toBeFalsy();

    await clientTransport.close();
    await serverTransport.close();
  });

  it("passes category filter to bridge", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    await client.callTool({ name: "list_operations", arguments: { category: "lint" } });

    const sentMsg = vi.mocked(bridge.sendAndWait).mock.lastCall![0];
    expect(sentMsg.type).toBe("run_operation");
    expect((sentMsg as any).params.category).toBe("lint");

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns error when bridge reports failure", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: false,
        error: "Plugin crashed",
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "list_operations",
      arguments: {},
    })) as ToolResult;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Plugin crashed");

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns error when bridge throws", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockRejectedValue(new Error("No plugin connected")),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "list_operations",
      arguments: {},
    })) as ToolResult;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("No plugin connected");

    await clientTransport.close();
    await serverTransport.close();
  });
});

describe("list_operations file argument", () => {
  it("asks the named file, not the most recently used one", async () => {
    const bridge = twoFileBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);
    await client.callTool({ name: "list_operations", arguments: { file: "b" } });
    const calls = (bridge.sendAndWait as any).mock.calls;
    expect(calls[calls.length - 1][2]).toBe("id-b");
    await clientTransport.close();
    await serverTransport.close();
  });

  it("an unknown file is an error listing the open files", async () => {
    const bridge = twoFileBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);
    const res = (await client.callTool({
      name: "list_operations",
      arguments: { file: "Nope" },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("Nope");
    expect(res.content[0].text).toContain("A");
    expect((bridge.sendAndWait as any).mock.calls).toHaveLength(0);
    await clientTransport.close();
    await serverTransport.close();
  });
});

// ─── list_operations total field ────────────────────────────────────

describe("list_operations tool total field", () => {
  it("wraps the bridge result with operations + total", async () => {
    const fakeManifests = [
      { name: "lint_styles", category: "lint", description: "x" },
      { name: "check_contrast", category: "accessibility", description: "y" },
      { name: "export_tokens", category: "tokens", description: "z" },
    ];
    const bridge = createMockBridge({
      sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
        id: "test",
        type: "result",
        success: true,
        result: fakeManifests,
      }),
    });
    const { client } = await setupClientServer(bridge);
    const res = (await client.callTool({ name: "list_operations", arguments: {} })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const payload = JSON.parse(res.content[0].text);
    expect(payload.total).toBe(3);
    expect(payload.operations).toEqual(fakeManifests);
  });

  it("preserves total when bridge result is already an empty array", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
        id: "test",
        type: "result",
        success: true,
        result: [],
      }),
    });
    const { client } = await setupClientServer(bridge);
    const res = (await client.callTool({ name: "list_operations", arguments: {} })) as ToolResult;
    const payload = JSON.parse(res.content[0].text);
    expect(payload.total).toBe(0);
    expect(payload.operations).toEqual([]);
  });
});

// ─── run_operation ──────────────────────────────────────────────────

describe("run_operation tool", () => {
  it("forwards operation name and params to bridge", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    await client.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles", params: { scope: "page" } },
    });

    const sentMsg = vi.mocked(bridge.sendAndWait).mock.lastCall![0];
    expect(sentMsg.type).toBe("run_operation");
    expect((sentMsg as any).operation).toBe("lint_styles");
    expect((sentMsg as any).params).toEqual({ scope: "page" });

    await clientTransport.close();
    await serverTransport.close();
  });

  it("carries session id/label and checkpoints: true", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport, session } = await setupClientServer(bridge);

    await client.callTool({ name: "run_operation", arguments: { name: "lint_styles" } });

    const sent = vi.mocked(bridge.sendAndWait).mock.lastCall![0] as any;
    expect(sent.session).toEqual({ id: session.id, label: session.label });
    expect(sent.checkpoints).toBe(true);

    await clientTransport.close();
    await serverTransport.close();
  });

  it("sends checkpoints: false when PLUGINOS_CHECKPOINTS=off", async () => {
    vi.stubEnv("PLUGINOS_CHECKPOINTS", "off");
    try {
      const bridge = createMockBridge();
      const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

      await client.callTool({ name: "run_operation", arguments: { name: "lint_styles" } });

      expect((vi.mocked(bridge.sendAndWait).mock.lastCall![0] as any).checkpoints).toBe(false);

      await clientTransport.close();
      await serverTransport.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("returns structured result on success", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: true,
        result: { count: 3, issues: [] },
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles" },
    })) as ToolResult;

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.count).toBe(3);
    expect(result.isError).toBeFalsy();

    await clientTransport.close();
    await serverTransport.close();
  });

  it("routes `file` (by name) to bridge.sendAndWait as the fileId", async () => {
    const bridge = twoFileBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    await client.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles", file: "b" },
    });

    const lastCall = vi.mocked(bridge.sendAndWait).mock.lastCall!;
    expect(lastCall[2]).toBe("id-b"); // third argument = fileId

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns error with operation name when bridge reports failure", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: false,
        error: "Node not found",
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles" },
    })) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("lint_styles");
    expect(result.content[0].text).toContain("Node not found");

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns error when bridge throws (e.g. timeout)", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockRejectedValue(new Error("Operation timed out after 30000ms")),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles" },
    })) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("timed out");

    await clientTransport.close();
    await serverTransport.close();
  });

  it("uses the IDLE_TIMEOUT_MS idle window for bridge.sendAndWait", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    await client.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles" },
    });

    const lastCall = vi.mocked(bridge.sendAndWait).mock.lastCall!;
    expect(lastCall[1]).toBe(IDLE_TIMEOUT_MS); // second argument = idle window

    await clientTransport.close();
    await serverTransport.close();
  });
});

// ─── execute_figma ──────────────────────────────────────────────────

describe("execute_figma tool", () => {
  it("returns execution result on success", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: true,
        result: { nodeCount: 42 },
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return figma.currentPage.children.length" },
    })) as ToolResult;

    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.result.nodeCount).toBe(42);
    expect(result.isError).toBeFalsy();

    await clientTransport.close();
    await serverTransport.close();
  });

  it("caps timeout at 120000ms", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1", timeout: 999999 },
    });

    const lastCall = vi.mocked(bridge.sendAndWait).mock.lastCall!;
    // safeTimeout = Math.min(999999, 120000) = 120000; the idle window is
    // max(IDLE_TIMEOUT_MS, safeTimeout + 2000 + the write's checkpoint allowance)
    expect(lastCall[1]).toBe(Math.max(IDLE_TIMEOUT_MS, 122000 + CHECKPOINT_WAIT_MS));

    // Also verify the execute message itself has capped timeout
    const sentMsg = lastCall[0];
    expect(sentMsg.type).toBe("execute");
    expect((sentMsg as any).timeout).toBe(120000);

    await clientTransport.close();
    await serverTransport.close();
  });

  it("uses default timeout of 5000ms when not specified", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    });

    const lastCall = vi.mocked(bridge.sendAndWait).mock.lastCall!;
    // default timeout = 5000: 5000 + 2000 + CHECKPOINT_WAIT_MS is under the idle window
    expect(lastCall[1]).toBe(Math.max(IDLE_TIMEOUT_MS, 7000 + CHECKPOINT_WAIT_MS));

    await clientTransport.close();
    await serverTransport.close();
  });

  it("accepts deprecated file_key as an alias for file", async () => {
    const bridge = twoFileBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1", file_key: "id-a" },
    });

    const lastCall = vi.mocked(bridge.sendAndWait).mock.lastCall!;
    expect(lastCall[2]).toBe("id-a");

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns error when execution fails", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: false,
        error: "ReferenceError: x is not defined",
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return x" },
    })) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Execution failed");
    expect(result.content[0].text).toContain("ReferenceError");

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns error when bridge throws", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockRejectedValue(new Error("Plugin disconnected")),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    })) as ToolResult;

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Plugin disconnected");

    await clientTransport.close();
    await serverTransport.close();
  });
});

// ─── get_status ─────────────────────────────────────────────────────

describe("get_status tool", () => {
  it("returns connected status with file info", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.connected).toBe(true);
    expect(parsed.fileId).toBe("mock-file");
    expect(parsed.fileName).toBe("Mock File");
    expect(parsed.connectedFiles).toBe(1);
    expect(result.isError).toBeFalsy();

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns disconnected status when no files connected", async () => {
    const bridge = createMockBridge({
      getStatus: vi.fn().mockReturnValue({
        connected: false,
        fileId: null,
        fileName: null,
        currentPage: null,
        port: 9500,
        connectedFiles: 0,
        rest: null,
      }),
      listFiles: vi.fn().mockReturnValue([]),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.connected).toBe(false);
    expect(parsed.fileId).toBeNull();
    expect(parsed.connectedFiles).toBe(0);

    await clientTransport.close();
    await serverTransport.close();
  });
});

// ─── get_status attachedAgents ─────────────────────────────────────

describe("get_status attachedAgents", () => {
  it("includes attachedAgents when a counter is provided", async () => {
    const bridge = createMockBridge();
    const { client } = await setupClientServerWithOpts(bridge, { getAgentCount: () => 3 });
    const result = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    const status = JSON.parse(result.content[0].text);
    expect(status.attachedAgents).toBe(3);
    expect(status.connected).toBe(true);
  });

  it("omits attachedAgents without a counter (back-compat)", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);
    const result = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    const status = JSON.parse(result.content[0].text);
    expect(status).not.toHaveProperty("attachedAgents");
    await clientTransport.close();
    await serverTransport.close();
  });
});

// ─── list_files ─────────────────────────────────────────────────────

describe("list_files tool", () => {
  it("returns files and this session's target", async () => {
    const bridge = createMockBridge();
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({ name: "list_files", arguments: {} })) as ToolResult;
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.target).toBeNull();
    expect(parsed.files).toHaveLength(1);

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns empty list when no files connected", async () => {
    const bridge = createMockBridge({
      listFiles: vi.fn().mockReturnValue([]),
      getStatus: vi.fn().mockReturnValue({
        connected: false,
        fileId: null,
        fileName: null,
        currentPage: null,
        port: 9500,
        connectedFiles: 0,
        rest: null,
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({ name: "list_files", arguments: {} })) as ToolResult;
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.target).toBeNull();
    expect(parsed.files).toHaveLength(0);

    await clientTransport.close();
    await serverTransport.close();
  });

  it("returns multiple files with correct total", async () => {
    const files = [
      {
        fileId: "file-a",
        fileName: "File A",
        currentPage: "Page 1",
        editorType: "figma" as const,
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
      },
      {
        fileId: "file-b",
        fileName: "File B",
        currentPage: "Page 2",
        editorType: "figma" as const,
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
      },
      {
        fileId: "file-c",
        fileName: "File C",
        currentPage: "Page 1",
        editorType: "figma" as const,
        background: false,
        stale: false,
        lastUserActivityAt: 0,
        targetedBy: [],
      },
    ];
    const bridge = createMockBridge({
      listFiles: vi.fn().mockReturnValue(files),
      getStatus: vi.fn().mockReturnValue({
        connected: true,
        fileId: "file-b",
        fileName: "File B",
        currentPage: "Page 2",
        port: 9500,
        connectedFiles: 3,
        rest: null,
      }),
    });
    const { client, clientTransport, serverTransport } = await setupClientServer(bridge);

    const result = (await client.callTool({ name: "list_files", arguments: {} })) as ToolResult;
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.files).toHaveLength(3);

    await clientTransport.close();
    await serverTransport.close();
  });
});

// ─── sessions and per-session targets ───────────────────────────────

describe("per-session file targets", () => {
  it("list_files {use} sets the sticky target and reports who targets each file", async () => {
    const registry = new SessionRegistry();
    const bridge = twoFileBridge();
    const { client } = await setupClientServer(bridge, registry);

    const res = (await client.callTool({
      name: "list_files",
      arguments: { use: "B" },
    })) as ToolResult;
    const parsed = JSON.parse(res.content[0].text);
    expect(parsed.target).toBe("id-b");
    const b = parsed.files.find((f: FileInfo) => f.fileId === "id-b");
    expect(b.targetedBy).toEqual(["Test client"]);
  });

  it("list_files {use} with no match is an error listing files", async () => {
    const { client } = await setupClientServer(twoFileBridge());
    const res = (await client.callTool({
      name: "list_files",
      arguments: { use: "nope" },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("A");
    expect(res.content[0].text).toContain("B");
  });

  it("two sessions on one bridge never cross files", async () => {
    const registry = new SessionRegistry();
    const bridge = twoFileBridge();
    const one = await setupClientServer(bridge, registry);
    const two = await setupClientServer(bridge, registry);

    await one.client.callTool({ name: "list_files", arguments: { use: "A" } });
    await two.client.callTool({ name: "list_files", arguments: { use: "B" } });

    const calls: Array<Promise<unknown>> = [];
    for (let i = 0; i < 10; i++) {
      calls.push(
        one.client.callTool({ name: "execute_figma", arguments: { code: `return "s1-${i}"` } })
      );
      calls.push(
        two.client.callTool({ name: "execute_figma", arguments: { code: `return "s2-${i}"` } })
      );
    }
    await Promise.all(calls);

    const sent = vi.mocked(bridge.sendAndWait).mock.calls;
    expect(sent).toHaveLength(20);
    for (const [msg, , fileId] of sent) {
      const code = (msg as { code: string }).code;
      if (code.includes('"s1-')) expect(fileId).toBe("id-a");
      else if (code.includes('"s2-')) expect(fileId).toBe("id-b");
      else throw new Error("unexpected message");
    }
  });

  it("a write with two files and no target errors instead of guessing", async () => {
    const bridge = twoFileBridge();
    const { client } = await setupClientServer(bridge);
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("A");
    expect(res.content[0].text).toContain("B");
    expect(bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("a read with two files and no target goes to the most recent file with a note", async () => {
    const bridge = createMockBridge({
      listFiles: vi.fn().mockReturnValue([FILE_A, FILE_B]),
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: true,
        result: { ok: true },
      }),
    });
    const { client } = await setupClientServer(bridge);
    const res = (await client.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles" },
    })) as ToolResult;
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![2]).toBe("id-a");
    expect(JSON.parse(res.content[0].text)._target_note).toContain("A");
  });

  async function elicitingClient(
    bridge: IPluginBridge,
    answer: (names: string[]) => { action: "accept" | "decline" | "cancel"; content?: object }
  ) {
    const registry = new SessionRegistry();
    const session = registry.create("Elicit client");
    session.clientSupportsElicitation = true;
    const server = createPluginOSServer(bridge, session, registry);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client(
      { name: "test-client", version: "1.0.0" },
      { capabilities: { elicitation: {} } }
    );
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      const schema = (req.params as { requestedSchema: { properties: Record<string, any> } })
        .requestedSchema;
      const names = Object.values(schema.properties)[0].enum as string[];
      return answer(names) as never;
    });
    await client.connect(clientTransport);
    return { client, session };
  }

  it("elicits a choice when the client supports it, and the choice becomes sticky", async () => {
    const bridge = twoFileBridge();
    const { client, session } = await elicitingClient(bridge, () => ({
      action: "accept",
      content: { file: "B" },
    }));
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![2]).toBe("id-b");
    expect(session.targetFileId).toBe("id-b");
  });

  it("a declined choice returns an error listing files and sends nothing", async () => {
    const bridge = twoFileBridge();
    const { client } = await elicitingClient(bridge, () => ({ action: "decline" }));
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("A");
    expect(res.content[0].text).toContain("B");
    expect(bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("get_status reports this session's label and target", async () => {
    const { client } = await setupClientServer(twoFileBridge());
    await client.callTool({ name: "list_files", arguments: { use: "A" } });
    const res = (await client.callTool({ name: "get_status", arguments: {} })) as ToolResult;
    const status = JSON.parse(res.content[0].text);
    expect(status.session).toEqual({ label: "Test client", target: "id-a" });
  });
});

// ─── write queue plumbing (Task 7) ──────────────────────────────────

describe("write queue kind and same-file note", () => {
  it("marks run_operation of a write op as a write and a read op as a read", async () => {
    const bridge = createMockBridge();
    const { client } = await setupClientServer(bridge);
    await client.callTool({ name: "run_operation", arguments: { name: "set_fills", params: {} } });
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![3]).toBe("write");
    await client.callTool({ name: "run_operation", arguments: { name: "lint_styles" } });
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![3]).toBe("read");
    await client.callTool({ name: "run_operation", arguments: { name: "reveal" } });
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![3]).toBe("read");
  });

  it("marks execute_figma as a write unless readOnly", async () => {
    const bridge = createMockBridge();
    const { client } = await setupClientServer(bridge);
    await client.callTool({ name: "execute_figma", arguments: { code: "return 1" } });
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![3]).toBe("write");
    await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1", readOnly: true },
    });
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![3]).toBe("read");
  });

  it("appends the queue note to an existing run_operation _note", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: true,
        result: { ok: true, _note: "no checkpoint" },
        queueNote: "Also edited by S1 in the last 5 min.",
      }),
    });
    const { client } = await setupClientServer(bridge);
    const r = (await client.callTool({
      name: "run_operation",
      arguments: { name: "set_fills", params: {} },
    })) as ToolResult;
    expect(JSON.parse(r.content[0].text)._note).toBe(
      "no checkpoint Also edited by S1 in the last 5 min."
    );
  });

  it("puts the queue note beside execute_figma's result, never inside it", async () => {
    const bridge = createMockBridge({
      sendAndWait: vi.fn().mockResolvedValue({
        id: "t",
        type: "result",
        success: true,
        result: { mine: 1 },
        queueNote: "Also edited by S1 in the last 5 min.",
      }),
    });
    const { client } = await setupClientServer(bridge);
    const r = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1" },
    })) as ToolResult;
    const parsed = JSON.parse(r.content[0].text);
    expect(parsed.result).toEqual({ mine: 1 });
    expect(parsed._note).toBe("Also edited by S1 in the last 5 min.");
  });
});
