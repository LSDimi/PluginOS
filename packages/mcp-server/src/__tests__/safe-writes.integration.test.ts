import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry } from "../sessions/session-registry.js";

// Spec acceptance tests 7 and 8, daemon half (Ruling 3): a real bridge and MCP
// server, with a scripted plugin socket replying the way the real handler does.
// The plugin half (real code paths against mock-figma) is
// packages/bridge-plugin/src/__tests__/safe-writes-acceptance.test.ts.
// Port 9870 only (never 9499-9510).

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

const PLAN = {
  nodeIds: Array.from({ length: 30 }, (_, i) => `1:${i}`),
  pageIds: ["0:1"],
  summary: "Rename 30 layers.",
  sample: [{ id: "1:0" }],
  fingerprint: "fp1",
  nodeFingerprints: {},
};

describe("safe writes through a real bridge", () => {
  let bridge: WebSocketPluginBridge;
  let plugin: WebSocket;
  let client: Client;
  let seen: any[] = [];
  let staleNext = false;

  beforeAll(async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9870, 9870], heartbeatMs: 0 });
    await bridge.start();
    plugin = new WebSocket("ws://127.0.0.1:9870");
    await new Promise<void>((r) => plugin.once("open", r));
    const reply = (id: string, body: Record<string, unknown>) =>
      plugin.send(JSON.stringify({ id, type: "result", ...body }));
    plugin.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type !== "run_operation" && msg.type !== "execute") return;
      seen.push(msg);
      if (msg.type === "execute") {
        if (/setCurrentPageAsync/.test(msg.code)) {
          reply(msg.id, {
            success: false,
            // The plugin's real focusError text (sandbox/figma-proxy.ts).
            error:
              "PLUGINOS_FOCUS_GUARD: figma.setCurrentPageAsync moves the user's view; use page.loadAsync() to reach other pages; only the reveal op may change page, selection or viewport.",
          });
        } else if (/pageNotLoaded/.test(msg.code)) {
          reply(msg.id, {
            success: false,
            error:
              "PLUGINOS_PAGE_NOT_LOADED: that page isn't loaded yet. Call 'await page.loadAsync()' first, or use 'await PluginOS.pageByName(name)' / 'await PluginOS.allPages()'.",
          });
        } else if (msg.readOnly && /createFrame/.test(msg.code)) {
          reply(msg.id, {
            success: false,
            error:
              "PLUGINOS_READ_ONLY: figma.createFrame writes to the document, but this execute_figma call is readOnly.",
          });
        } else if (msg.readOnly) {
          reply(msg.id, { success: true, result: 1 });
        } else {
          reply(msg.id, {
            success: true,
            result: "ok",
            meta: { journal_entry: "s/1" },
          });
        }
      } else if (msg.operation === "rename_layers") {
        if (msg.params?._apply) {
          if (staleNext) {
            reply(msg.id, {
              success: false,
              error: "PLAN_STALE: node 1:7 changed since the plan was made. Nothing was applied.",
            });
          } else {
            reply(msg.id, { success: true, result: { renamed: 30, journal_entry: "s/2" } });
          }
        } else {
          reply(msg.id, { success: true, result: { _plan: PLAN } });
        }
      } else if (msg.operation === "revert") {
        reply(msg.id, {
          success: true,
          result: {
            restored: 2,
            skipped: [{ id: "1:2", reason: "changed by someone since" }],
            removed_created: 0,
            manual: [],
            reverted: ["s/1"],
          },
        });
      }
    });
    plugin.send(
      JSON.stringify({
        type: "status",
        fileId: "f1",
        fileName: "F",
        currentPage: "Page 1",
        features: ["safe-writes"],
      })
    );
    while (!bridge.isConnected("f1")) await new Promise((r) => setTimeout(r, 10));

    const registry = new SessionRegistry();
    const server = createPluginOSServer(bridge, registry.create("test"), registry);
    const [c, s] = InMemoryTransport.createLinkedPair();
    await server.connect(s);
    client = new Client({ name: "t", version: "1" });
    await client.connect(c);
  });

  afterAll(async () => {
    plugin.terminate();
    await bridge.close();
  });

  afterEach(() => {
    seen = [];
    staleNext = false;
    delete process.env.PLUGINOS_CHECKPOINTS;
  });

  it("acceptance 7 (daemon pass-through; the guard itself is tested plugin-side): a focus-guard error reaches the agent starting with PLUGINOS_FOCUS_GUARD", async () => {
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "await figma.setCurrentPageAsync(p);" },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/^PLUGINOS_FOCUS_GUARD: figma\.setCurrentPageAsync/);
  });

  it("a page-not-loaded error reaches the agent starting with PLUGINOS_PAGE_NOT_LOADED", async () => {
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "pageNotLoaded();", readOnly: true },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/^PLUGINOS_PAGE_NOT_LOADED: that page isn't loaded yet/);
  });

  it("a readOnly write error reaches the agent starting with PLUGINOS_READ_ONLY", async () => {
    const res = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "figma.createFrame();", readOnly: true },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/^PLUGINOS_READ_ONLY: figma\.createFrame/);
  });

  it("readOnly and the checkpoint switch reach the plugin; journal fields come back beside result", async () => {
    const ro = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "return 1;", readOnly: true },
    })) as ToolResult;
    expect(JSON.parse(ro.content[0].text).result).toBe(1);
    expect(seen[0].readOnly).toBe(true);

    const w = (await client.callTool({
      name: "execute_figma",
      arguments: { code: "figma.createFrame();" },
    })) as ToolResult;
    const payload = JSON.parse(w.content[0].text);
    expect(payload.result).toBe("ok");
    expect(payload.journal_entry).toBe("s/1");
    expect(seen[1].readOnly).not.toBe(true);
    expect(seen[1].checkpoints).not.toBe(false);
    expect(seen[1].session.label).toBeTruthy();

    process.env.PLUGINOS_CHECKPOINTS = "off";
    await client.callTool({ name: "execute_figma", arguments: { code: "figma.createFrame();" } });
    expect(seen[2].checkpoints).toBe(false);
  });

  it("a bulk write returns a plan_id; the apply sends the fingerprint, not agent input", async () => {
    const first = (await client.callTool({
      name: "run_operation",
      arguments: { name: "rename_layers", params: { prefix: "x-" } },
    })) as ToolResult;
    const plan = JSON.parse(first.content[0].text);
    expect(plan.plan_id).toMatch(/^plan_[0-9a-f]{8}$/);
    expect(seen).toHaveLength(1);

    const applied = (await client.callTool({
      name: "run_operation",
      arguments: { plan_id: plan.plan_id },
    })) as ToolResult;
    expect(JSON.parse(applied.content[0].text).renamed).toBe(30);
    expect(seen[1].params._apply.fingerprint).toBe("fp1");
  });

  it("PLAN_STALE from the plugin reaches the agent, and the plan is gone afterwards", async () => {
    const first = (await client.callTool({
      name: "run_operation",
      arguments: { name: "rename_layers", params: { prefix: "x-" } },
    })) as ToolResult;
    const { plan_id } = JSON.parse(first.content[0].text);
    staleNext = true;
    const applied = (await client.callTool({
      name: "run_operation",
      arguments: { plan_id },
    })) as ToolResult;
    expect(applied.isError).toBe(true);
    expect(applied.content[0].text).toMatch(/PLAN_STALE/);
    expect(applied.content[0].text).toMatch(/1:7/);
    const again = (await client.callTool({
      name: "run_operation",
      arguments: { plan_id },
    })) as ToolResult;
    expect(again.content[0].text).toMatch(/PLAN_NOT_FOUND/);
  });

  it("acceptance 8 (daemon pass-through; the revert rule is tested plugin-side): revert's skipped nodes reach the agent", async () => {
    const res = (await client.callTool({
      name: "run_operation",
      arguments: { name: "revert", params: {} },
    })) as ToolResult;
    const out = JSON.parse(res.content[0].text);
    expect(out.skipped).toEqual([{ id: "1:2", reason: "changed by someone since" }]);
    expect(out.restored).toBe(2);
    // revert is never planned: it was sent straight to the plugin
    expect(seen[0].operation).toBe("revert");
  });
});
