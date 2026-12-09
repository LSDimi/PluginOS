import { describe, it, expect, vi, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { runDaemon, type DaemonHandle } from "../../daemon.js";
import { connectDaemonLink } from "../../shim/daemon-link.js";
import { createAgentHello, parseAgentMessage } from "../../agent/protocol.js";
import { PLUGINOS_PROTOCOL, type DiscoveryInfo } from "@pluginos/shared";
import {
  compareVersions,
  shouldHandOver,
  HandoverCoordinator,
  type HandoverSocket,
} from "../handover.js";

// Own range (>= 9740, clear of control-port.test's 9740-9742).
const DEAD_PORT = 9750;
const LIVE_PORT = 9751;
// In-process daemon for the drain test: control 9752, plugin range 9753-9755.
const DRAIN_CONTROL = 9752;
const DRAIN_RANGE: [number, number] = [9753, 9755];

describe("compareVersions", () => {
  it("orders semver including prerelease", () => {
    expect(compareVersions("1.0.0-beta.2", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0-beta.2")).toBe(1);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBe(-1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-beta")).toBe(-1);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBe(1);
  });
});

describe("shouldHandOver", () => {
  it("is true only when the shim is strictly newer", () => {
    expect(shouldHandOver("1.0.0", "1.0.1")).toBe(true);
    expect(shouldHandOver("1.1.0", "1.0.9")).toBe(false);
    expect(shouldHandOver("1.0.0", "1.0.0")).toBe(false);
    expect(shouldHandOver("1.0.0-beta.2", "1.0.0")).toBe(true);
  });
});

/** In-memory agent socket: records what the daemon sends and acks
 *  HANDOVER_STATE with HANDOVER_DONE like a real newer shim. */
function fakeSocket(): HandoverSocket & { sent: Array<{ type: string; at: number }> } {
  const listeners = new Set<(data: Buffer | string) => void>();
  const sent: Array<{ type: string; at: number }> = [];
  return {
    sent,
    send(data: string) {
      const msg = JSON.parse(data) as { type: string };
      sent.push({ type: msg.type, at: Date.now() });
      if (msg.type === "HANDOVER_STATE") {
        setTimeout(() => {
          for (const l of [...listeners]) l(JSON.stringify({ type: "HANDOVER_DONE" }));
        }, 10);
      }
    },
    on(_event: "message", cb: (data: Buffer | string) => void) {
      listeners.add(cb);
    },
    off(_event: "message", cb: (data: Buffer | string) => void) {
      listeners.delete(cb);
    },
  };
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve()));
}

describe("HandoverCoordinator", () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (server?.listening) await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  });

  it("waits for idle before offering, then hands over to a new daemon that answers", async () => {
    server = createServer((_req, res) => {
      const info: DiscoveryInfo = {
        product: "pluginos",
        protocol: PLUGINOS_PROTOCOL,
        role: "daemon",
        packageVersion: "1.0.1",
        startedAt: Date.now(),
        pluginPort: 9500,
        controlPort: LIVE_PORT,
      };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(info));
    });
    const t0 = Date.now();
    const closeListeners = vi.fn(async () => {
      await listen(server!, LIVE_PORT); // the "new daemon" comes up after we let go
    });
    const rebind = vi.fn(async () => {});
    const coordinator = new HandoverCoordinator({
      isIdle: () => Date.now() - t0 >= 500,
      exportState: () => [{ sessionId: "s1", label: "a", targetFileId: null }],
      closeListeners,
      rebind,
      controlPort: LIVE_PORT,
    });
    const socket = fakeSocket();

    expect(await coordinator.offerTo(socket)).toBe("done");
    const offer = socket.sent.find((m) => m.type === "HANDOVER_OFFER");
    expect(offer).toBeDefined();
    expect(offer!.at - t0).toBeGreaterThanOrEqual(500);
    expect(socket.sent.map((m) => m.type)).toEqual(["HANDOVER_OFFER", "HANDOVER_STATE"]);
    expect(closeListeners).toHaveBeenCalledTimes(1);
    expect(rebind).not.toHaveBeenCalled();
  });

  it("rebinds and aborts when the new daemon never answers", async () => {
    const closeListeners = vi.fn(async () => {});
    const rebind = vi.fn(async () => {});
    const coordinator = new HandoverCoordinator({
      isIdle: () => true,
      exportState: () => [],
      closeListeners,
      rebind,
      controlPort: DEAD_PORT,
    });
    const started = Date.now();
    expect(await coordinator.offerTo(fakeSocket())).toBe("aborted");
    expect(closeListeners).toHaveBeenCalledTimes(1);
    expect(rebind).toHaveBeenCalledTimes(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2900);
  }, 10_000);
});

describe("handover drain", () => {
  let dir: string;
  let daemon: DaemonHandle | null = null;
  let fakeNew: Server | null = null;
  const prevVersion = process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;

  afterEach(async () => {
    await daemon?.close();
    daemon = null;
    if (fakeNew?.listening) await new Promise<void>((r) => fakeNew!.close(() => r()));
    fakeNew = null;
    if (prevVersion === undefined) delete process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
    else process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = prevVersion;
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("a call started after the idle check completes with its real result across the handover", async () => {
    dir = await mkdtemp(join(tmpdir(), "pluginos-drain-"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE = "1.0.0";
    const started = await runDaemon({
      controlPort: DRAIN_CONTROL,
      portRange: DRAIN_RANGE,
      stateDir: dir,
      onExpire: () => {},
    });
    if ("mode" in started) throw new Error("control port busy");
    daemon = started;

    // An older session, idle at offer time.
    const older = await connectDaemonLink(DRAIN_CONTROL, "1.0.0");
    let olderClosed = false;
    older.onClose(() => {
      olderClosed = true;
    });

    // The newer "shim": on HANDOVER_STATE, start a call on the older session
    // (so it is in flight after the idle check), then ack and bring up a
    // stand-in new daemon on the control port.
    let inFlightCall: Promise<unknown> | null = null;
    const newer = new WebSocket(`ws://127.0.0.1:${DRAIN_CONTROL}/agent`);
    await new Promise<void>((r) => newer.once("open", () => r()));
    newer.on("message", (data: Buffer) => {
      const msg = parseAgentMessage(data.toString());
      if (msg?.type !== "HANDOVER_STATE") return;
      inFlightCall = older.client.callTool({
        name: "wait_for_reconnect",
        arguments: { timeoutSec: 2 },
      });
      setTimeout(() => {
        newer.send(JSON.stringify({ type: "HANDOVER_DONE" }));
        fakeNew = createServer((_req, res) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              product: "pluginos",
              protocol: 1,
              role: "daemon",
              packageVersion: "1.0.1",
              startedAt: Date.now(),
              pluginPort: null,
              controlPort: DRAIN_CONTROL,
            })
          );
        });
        const tryListen = (): void => {
          fakeNew!.once("error", () => setTimeout(tryListen, 50));
          fakeNew!.listen(DRAIN_CONTROL, "127.0.0.1");
        };
        tryListen();
      }, 200);
    });
    newer.send(JSON.stringify(createAgentHello("1.0.1")));

    await vi.waitFor(() => expect(inFlightCall).not.toBeNull(), { timeout: 5_000 });
    const res = (await inFlightCall!) as { isError?: boolean; content: Array<{ text: string }> };
    // The real tool result (no plugin → connected:false), not "daemon restarting".
    expect(res.content[0].text).not.toContain("daemon restarting");
    expect(JSON.parse(res.content[0].text)).toMatchObject({ connected: false, timeoutSec: 2 });

    // Once its call is answered, the older session is released to re-link.
    await vi.waitFor(() => expect(olderClosed).toBe(true), { timeout: 5_000 });
    newer.terminate();
  }, 20_000);
});
