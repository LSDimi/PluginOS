import { describe, it, expect, vi, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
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
