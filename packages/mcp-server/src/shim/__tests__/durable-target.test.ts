import { describe, it, expect, afterEach, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { FileInfo, IPluginBridge } from "@pluginos/shared";
import { UpgradeRouter } from "../../agent/upgrade-router.js";
import { AgentEndpoint } from "../../agent/daemon-endpoint.js";
import { SessionRegistry } from "../../sessions/session-registry.js";
import { connectDaemonLink } from "../daemon-link.js";
import { LinkManager } from "../link-manager.js";
import { createSessionLabelUpdate } from "../../agent/protocol.js";

// The shim owns its session's target: it survives relinks, handovers and
// daemon restarts, and a restored target that is not open is never swapped
// for another file.

const PORT_1 = 9770;
const PORT_2 = 9771;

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

const A = file("id-a", "A");
const B = file("id-b", "B");

function mockBridge(files: FileInfo[]): IPluginBridge {
  return {
    sendAndWait: vi.fn().mockResolvedValue({ id: "t", type: "result", success: true, result: {} }),
    getStatus: vi.fn().mockReturnValue({
      connected: true,
      fileId: null,
      fileName: null,
      currentPage: null,
      port: 0,
      connectedFiles: files.length,
      rest: null,
    }),
    listFiles: vi.fn().mockReturnValue(files),
    isConnected: vi.fn().mockReturnValue(true),
  };
}

interface Daemon {
  http: Server;
  endpoint: AgentEndpoint;
  registry: SessionRegistry;
}

async function startDaemon(port: number, bridge: IPluginBridge, registry = new SessionRegistry()) {
  const http = createServer();
  const endpoint = new AgentEndpoint(bridge, "1.0.0", registry, undefined, 1000);
  endpoint.register(new UpgradeRouter(http));
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  const d: Daemon = { http, endpoint, registry };
  daemons.push(d);
  return d;
}

async function stopDaemon(d: Daemon): Promise<void> {
  await d.endpoint.close();
  await new Promise<void>((r) => d.http.close(() => r()));
}

const daemons: Daemon[] = [];
const managers: LinkManager[] = [];
const relinks = new Map<LinkManager, number>();

function shim(getPort: () => number): LinkManager {
  let mgr: LinkManager | null = null;
  mgr = new LinkManager({
    decideRole: async () => ({
      mode: "attach" as const,
      port: getPort(),
      info: {
        product: "pluginos" as const,
        protocol: 1,
        role: "daemon" as const,
        packageVersion: "1.0.0",
        startedAt: 1,
        pluginPort: null,
        controlPort: getPort(),
      },
    }),
    connectLink: (port) =>
      connectDaemonLink(port, "1.0.0", {
        sessionId: "shim-durable",
        targetFileId: mgr!.knownTarget(),
      }),
    startDaemon: async () => ({ mode: "busy" as const }),
    onRelink: () => relinks.set(mgr!, (relinks.get(mgr!) ?? 0) + 1),
    retryDelayMs: 20,
    jitterMs: () => 5,
  });
  mgr.setSessionInfo(createSessionLabelUpdate("Claude (Steve)", false));
  managers.push(mgr);
  return mgr;
}

async function call(mgr: LinkManager, name: string, args: Record<string, unknown>) {
  const client = await mgr.waitForLink(2000);
  if (!client) throw new Error("no link");
  return (await client.callTool({ name, arguments: args })) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
}

/** Drop the link from the daemon side and wait until the shim has relinked to `to`. */
async function blipAndWait(mgr: LinkManager, from: Daemon, to: Daemon): Promise<void> {
  const before = relinks.get(mgr) ?? 0;
  await from.endpoint.drain(0);
  await vi.waitFor(() => expect(relinks.get(mgr) ?? 0).toBeGreaterThan(before), {
    timeout: 3000,
  });
  expect(to.endpoint.getCount()).toBe(1);
}

describe("durable per-session targets", () => {
  afterEach(async () => {
    for (const m of managers.splice(0)) await m.stop();
    for (const d of daemons.splice(0)) await stopDaemon(d);
  });

  it("relink to the same daemon keeps the target", async () => {
    const bridge = mockBridge([A, B]);
    const d = await startDaemon(PORT_1, bridge);
    const mgr = shim(() => PORT_1);
    await mgr.start();
    await call(mgr, "list_files", { use: "A" });
    await vi.waitFor(() => expect(mgr.knownTarget()).toBe("id-a"));

    await blipAndWait(mgr, d, d);
    const res = await call(mgr, "execute_figma", { code: "return 1" });
    expect(res.isError).toBeFalsy();
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![2]).toBe("id-a");
  });

  it("relink never adopts another session's file", async () => {
    const bridge = mockBridge([A, B]);
    const d = await startDaemon(PORT_1, bridge);
    const mgr = shim(() => PORT_1);
    await mgr.start();
    await call(mgr, "list_files", { use: "A" });
    await vi.waitFor(() => expect(mgr.knownTarget()).toBe("id-a"));

    // A's plugin is reconnecting; only B (Steve's file) is connected.
    vi.mocked(bridge.listFiles).mockReturnValue([B]);
    await blipAndWait(mgr, d, d);
    const res = await call(mgr, "execute_figma", { code: "return 1" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("not connected right now");
    expect(res.content[0].text).not.toContain("id-b");
    expect(bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("a write after relink waits for the reconnecting target and lands there", async () => {
    const bridge = mockBridge([A, B]);
    const d = await startDaemon(PORT_1, bridge);
    const mgr = shim(() => PORT_1);
    await mgr.start();
    await call(mgr, "list_files", { use: "A" });
    await vi.waitFor(() => expect(mgr.knownTarget()).toBe("id-a"));
    expect(mgr.knownTargetName()).toBe("A");

    vi.mocked(bridge.listFiles).mockReturnValue([B]);
    await blipAndWait(mgr, d, d);
    setTimeout(() => vi.mocked(bridge.listFiles).mockReturnValue([B, A]), 300);
    const res = await call(mgr, "execute_figma", { code: "return 1" });
    expect(res.isError).toBeFalsy();
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![2]).toBe("id-a");
  });

  it("a target changed during the handover drain survives the handover", async () => {
    const bridge = mockBridge([A, B]);
    const oldD = await startDaemon(PORT_1, bridge);
    let port = PORT_1;
    const mgr = shim(() => port);
    await mgr.start();
    await call(mgr, "list_files", { use: "A" });

    const exportedAtOffer = oldD.registry.export(); // target A
    await call(mgr, "list_files", { use: "B" }); // changed while draining
    await vi.waitFor(() => expect(mgr.knownTarget()).toBe("id-b"));

    const imported = new SessionRegistry();
    imported.import(exportedAtOffer);
    const newD = await startDaemon(PORT_2, bridge, imported);
    port = PORT_2;
    await blipAndWait(mgr, oldD, newD);

    const listed = JSON.parse((await call(mgr, "list_files", {})).content[0].text);
    expect(listed.target).toBe("id-b");
  });

  it("daemon restart (new daemon, same shim) restores the target", async () => {
    const bridge = mockBridge([A, B]);
    const first = await startDaemon(PORT_1, bridge);
    let port = PORT_1;
    const mgr = shim(() => port);
    await mgr.start();
    await call(mgr, "list_files", { use: "B" });
    await vi.waitFor(() => expect(mgr.knownTarget()).toBe("id-b"));

    const second = await startDaemon(PORT_2, bridge); // fresh registry: knows nothing
    port = PORT_2;
    await stopDaemon(first);
    daemons.splice(daemons.indexOf(first), 1);
    await vi.waitFor(() => expect(relinks.get(mgr) ?? 0).toBe(1), { timeout: 3000 });
    expect(second.endpoint.getCount()).toBe(1);

    await call(mgr, "execute_figma", { code: "return 1" });
    expect(vi.mocked(bridge.sendAndWait).mock.lastCall![2]).toBe("id-b");
  });
});
