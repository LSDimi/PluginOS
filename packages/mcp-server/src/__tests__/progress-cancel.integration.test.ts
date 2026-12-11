import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { runDaemon, type DaemonHandle } from "../daemon.js";
import { connectDaemonLink, type DaemonLink } from "../shim/daemon-link.js";
import { createShimServer } from "../shim/passthrough-server.js";
import { getPackageVersion } from "../version.js";

// Acceptance test 9: progress and cancel travel agent -> shim -> daemon ->
// plugin and back. Real daemon, real shim, MCP Client on the agent side,
// scripted plugin. Ports 9881-9882 only (never the live 9499-9510 range).
const PLUGIN_PORT = 9881;
const CONTROL = 9882;

// A short idle window so "no token" proves PROGRESS still keeps a call alive.
const { IDLE_MS } = vi.hoisted(() => ({ IDLE_MS: 500 }));
vi.mock("@pluginos/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@pluginos/shared")>()),
  IDLE_TIMEOUT_MS: IDLE_MS,
}));

type Req = { type: string; id: string; progress?: boolean; operation?: string };
type Send = (m: Record<string, unknown>) => void;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

/** A scripted bridge plugin: `onRequest` answers run_operation / execute. */
class ScriptedPlugin {
  ws: WebSocket | null = null;
  frames: Req[] = [];
  onRequest: (req: Req, send: Send) => void = () => {};

  async start(): Promise<void> {
    const ws = new WebSocket(`ws://127.0.0.1:${PLUGIN_PORT}/`);
    this.ws = ws;
    const send: Send = (m) => ws.send(JSON.stringify(m));
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as Req;
      this.frames.push(msg);
      if (msg.type === "SERVER_HELLO") {
        send({
          type: "status",
          fileId: "syn_progress",
          fileName: "Progress Board",
          currentPage: "Page 1",
          lastUserActivityAt: Date.now(),
          features: ["safe-writes", "progress"],
        });
      } else if (msg.type === "ping") {
        send({ type: "pong" });
      } else if (msg.type === "execute" || msg.type === "run_operation") {
        this.onRequest(msg, send);
      }
    });
    ws.on("error", () => {});
    await new Promise((r) => ws.once("open", r));
  }

  requests(): Req[] {
    return this.frames.filter((f) => f.type === "execute" || f.type === "run_operation");
  }

  stop(): void {
    this.ws?.terminate();
  }
}

describe("progress and cancel, agent to plugin (acceptance test 9)", () => {
  let dir: string;
  let daemon: DaemonHandle | null = null;
  let link: DaemonLink | null = null;
  let agent: Client | null = null;
  let plugin: ScriptedPlugin;
  /** Every JSON-RPC method the agent's transport received. */
  let agentInbox: string[];
  const errors: unknown[] = [];
  const onUnhandled = (e: unknown): void => {
    errors.push(e);
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-progress-"));
    vi.stubEnv("PLUGINOS_STATE_DIR", dir);
    errors.length = 0;
    process.on("unhandledRejection", onUnhandled);
    const h = await runDaemon({
      controlPort: CONTROL,
      portRange: [PLUGIN_PORT, PLUGIN_PORT],
      stateDir: dir,
    });
    if ("mode" in h) throw new Error("control port busy");
    daemon = h;
    plugin = new ScriptedPlugin();
    await plugin.start();
    await until(() => daemon!.bridge.isConnected("syn_progress"), "plugin registered");

    // Same version as the daemon: no handover offer mid-test.
    const version = getPackageVersion();
    link = await connectDaemonLink(CONTROL, version);
    const shim = createShimServer(async () => link!.client, version);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await shim.connect(st);
    agent = new Client({ name: "agent", version: "1.0.0" });
    await agent.connect(ct);
    agentInbox = [];
    const inner = ct.onmessage!;
    ct.onmessage = (m: JSONRPCMessage) => {
      if ("method" in m) agentInbox.push(m.method);
      inner(m);
    };
  });

  afterEach(async () => {
    process.off("unhandledRejection", onUnhandled);
    await agent?.close().catch(() => {});
    await link?.close().catch(() => {});
    plugin?.stop();
    if (daemon) await daemon.close();
    daemon = null;
    link = null;
    agent = null;
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("progress reaches the agent", async () => {
    plugin.onRequest = (req, send) => {
      void (async () => {
        for (let i = 1; i <= 3; i++) {
          await sleep(20);
          send({ type: "PROGRESS", id: req.id, done: i * 100, total: 300, message: `step ${i}` });
        }
        await sleep(20);
        send({ type: "result", id: req.id, success: true, result: { issues: [], scanned: 300 } });
      })();
    };
    const seen: Array<{ progress: number; total?: number; message?: string }> = [];
    const res = (await agent!.callTool(
      { name: "run_operation", arguments: { name: "lint_styles", params: {} } },
      undefined,
      { onprogress: (p) => seen.push(p) }
    )) as { isError?: boolean; structuredContent?: Record<string, unknown> };
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ scanned: 300 });
    expect(plugin.requests()[0]!.progress).toBe(true);
    expect(seen.map((p) => p.progress)).toEqual([100, 200, 300]);
    expect(seen[0]).toMatchObject({ total: 300, message: "step 1" });
  });

  it("cancel reaches the plugin", async () => {
    const consoleError = vi.spyOn(console, "error");
    let cancelledReply: Promise<void> | null = null;
    plugin.onRequest = (req, send) => {
      send({ type: "PROGRESS", id: req.id, done: 1000, total: 10000 });
      cancelledReply = until(
        () => plugin.frames.some((f) => f.type === "CANCEL" && f.id === req.id),
        "CANCEL"
      ).then(() =>
        send({
          type: "result",
          id: req.id,
          success: true,
          result: { partial: true, cancelled: true, scanned: 2000 },
        })
      );
    };
    const ac = new AbortController();
    const call = agent!.callTool(
      { name: "run_operation", arguments: { name: "lint_styles", params: {} } },
      undefined,
      { signal: ac.signal, onprogress: () => ac.abort() }
    );
    await expect(call).rejects.toThrow();
    const id = plugin.requests()[0]!.id;
    await until(() => plugin.frames.some((f) => f.type === "CANCEL"), "CANCEL at the plugin");
    expect(plugin.frames.find((f) => f.type === "CANCEL")).toEqual({ type: "CANCEL", id });
    await cancelledReply;
    await sleep(100);
    expect(errors).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("no token, no notifications: PROGRESS still keeps a long call alive past the idle window", async () => {
    plugin.onRequest = (req, send) => {
      // Like the real plugin: PROGRESS only when the daemon asked for it.
      if (req.progress !== true) return;
      void (async () => {
        const start = Date.now();
        let i = 0;
        while (Date.now() - start < IDLE_MS * 3) {
          await sleep(200);
          send({ type: "PROGRESS", id: req.id, done: ++i });
        }
        send({ type: "result", id: req.id, success: true, result: { scanned: i } });
      })();
    };
    const res = (await agent!.callTool({
      name: "run_operation",
      arguments: { name: "lint_styles", params: {} },
    })) as { isError?: boolean; content: Array<{ text: string }> };
    expect(res.isError, res.content[0]?.text).toBeFalsy();
    expect(agentInbox).not.toContain("notifications/progress");
  });

  it("PluginOS.progress in execute_figma reaches the agent", async () => {
    plugin.onRequest = (req, send) => {
      void (async () => {
        await sleep(20);
        send({ type: "PROGRESS", id: req.id, done: 5, total: 10, message: "half" });
        await sleep(20);
        send({ type: "result", id: req.id, success: true, result: 42, meta: {} });
      })();
    };
    const seen: Array<{ progress: number; total?: number; message?: string }> = [];
    const res = (await agent!.callTool(
      {
        name: "execute_figma",
        arguments: { code: "PluginOS.progress(5, 10, 'half'); return 42;", readOnly: true },
      },
      undefined,
      { onprogress: (p) => seen.push(p) }
    )) as { isError?: boolean; structuredContent?: Record<string, unknown> };
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ result: 42 });
    expect(plugin.requests()[0]!.progress).toBe(true);
    expect(seen).toEqual([{ progress: 5, total: 10, message: "half" }]);
  });

  it("execute_figma surfaces a post-cancel finish as cancelled: true", async () => {
    plugin.onRequest = (req, send) => {
      send({ type: "result", id: req.id, success: true, result: 7, meta: { cancelled: true } });
    };
    const res = (await agent!.callTool({
      name: "execute_figma",
      arguments: { code: "return 7", readOnly: true },
    })) as { isError?: boolean; structuredContent?: Record<string, unknown> };
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ result: 7, cancelled: true });
  });
});
