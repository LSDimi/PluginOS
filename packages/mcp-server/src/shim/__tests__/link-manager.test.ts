import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { LinkManager, type LinkManagerDeps } from "../link-manager.js";
import type { DaemonLink } from "../daemon-link.js";
import type { DaemonHandle } from "../../daemon.js";
import type { HandoverMessage } from "../../agent/protocol.js";

function fakeLink(): DaemonLink & { emitClose: () => void } {
  let closeCb: (() => void) | null = null;
  return {
    client: { fake: true } as never,
    serverVersion: "0.7.0",
    onClose(cb) {
      closeCb = cb;
    },
    close: vi.fn(async () => {}),
    emitClose() {
      closeCb?.();
    },
  };
}

function fakeHandle(controlPort: number, count = 1): DaemonHandle {
  return {
    controlPort,
    pluginPort: 9500,
    startedAt: 1,
    bridge: {} as never,
    agentEndpoint: { getCount: () => count } as never,
    close: vi.fn(async () => {}),
  } as unknown as DaemonHandle;
}

const DAEMON_INFO = {
  product: "pluginos" as const,
  protocol: 1,
  role: "daemon" as const,
  packageVersion: "1.0.0",
  startedAt: 1,
  pluginPort: 9500,
  controlPort: 9500,
};

function deps(overrides: Partial<LinkManagerDeps>): LinkManagerDeps {
  return {
    decideRole: vi.fn(async () => ({ mode: "host" as const })),
    connectLink: vi.fn(async () => fakeLink()),
    startDaemon: vi.fn(async () => fakeHandle(9500)),
    retryDelayMs: 10,
    jitterMs: () => 1,
    ...overrides,
  };
}

describe("LinkManager", () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it("attaches when decideRole says attach", async () => {
    const link = fakeLink();
    const d = deps({
      decideRole: vi.fn(async () => ({ mode: "attach" as const, port: 9500, info: DAEMON_INFO })),
      connectLink: vi.fn(async () => link),
    });
    const mgr = new LinkManager(d);
    await mgr.start();
    expect(await mgr.waitForLink(100)).toBe(link.client);
    expect(mgr.isHosting()).toBe(false);
    expect(d.startDaemon).not.toHaveBeenCalled();
    await mgr.stop();
  });

  it("promotes (bind + loopback) when no daemon exists", async () => {
    const link = fakeLink();
    const d = deps({
      decideRole: vi.fn(async () => ({ mode: "host" as const })),
      startDaemon: vi.fn(async () => fakeHandle(9501)),
      connectLink: vi.fn(async (port: number) => {
        expect(port).toBe(9501); // loopback to own daemon
        return link;
      }),
    });
    const mgr = new LinkManager(d);
    await mgr.start();
    expect(mgr.isHosting()).toBe(true);
    expect(await mgr.waitForLink(100)).toBe(link.client);
    await mgr.stop();
  });

  it("re-decides and attaches to the race winner when startDaemon reports busy", async () => {
    const link = fakeLink();
    const winner = {
      product: "pluginos" as const,
      protocol: 1,
      role: "daemon" as const,
      packageVersion: "1.0.0",
      startedAt: 1,
      pluginPort: 9500,
      controlPort: 9502,
    };
    const decideRole = vi
      .fn()
      .mockResolvedValueOnce({ mode: "host" })
      .mockResolvedValue({ mode: "attach", port: 9502, info: winner });
    const d = deps({
      decideRole,
      startDaemon: vi.fn(async () => ({ mode: "busy" as const })),
      connectLink: vi.fn(async (port: number) => {
        expect(port).toBe(9502);
        return link;
      }),
    });
    const mgr = new LinkManager(d);
    await mgr.start();
    expect(mgr.isHosting()).toBe(false);
    expect(d.startDaemon).toHaveBeenCalledTimes(1);
    expect(await mgr.waitForLink(100)).toBe(link.client);
    await mgr.stop();
  });

  it("blocks (no daemon, no retries) when the control port is foreign, then recovers on re-probe", async () => {
    const link = fakeLink();
    const decideRole = vi
      .fn()
      .mockResolvedValueOnce({ mode: "foreign", port: 9499 })
      .mockResolvedValue({ mode: "host" });
    const d = deps({ decideRole, reprobeMs: 30, connectLink: vi.fn(async () => link) });
    const mgr = new LinkManager(d);
    await mgr.start();
    expect(mgr.blockedReason()).toEqual({ mode: "foreign", port: 9499 });
    expect(d.startDaemon).not.toHaveBeenCalled();
    expect(await mgr.waitForLink(1000)).toBeNull(); // blocked: answers immediately

    await vi.waitFor(() => expect(mgr.isHosting()).toBe(true));
    expect(mgr.blockedReason()).toBeNull();
    expect(decideRole).toHaveBeenCalledTimes(2);
    await mgr.stop();
  });

  it("blocks on an incompatible daemon and does not retry before the re-probe interval", async () => {
    const info = {
      product: "pluginos" as const,
      protocol: 2,
      role: "daemon" as const,
      packageVersion: "2.0.0",
      startedAt: 1,
      pluginPort: 9500,
      controlPort: 9499,
    };
    const decideRole = vi.fn(async () => ({ mode: "incompatible" as const, info }));
    const d = deps({ decideRole, reprobeMs: 60_000 });
    const mgr = new LinkManager(d);
    await mgr.start();
    expect(mgr.blockedReason()).toEqual({ mode: "incompatible", info });
    await new Promise((r) => setTimeout(r, 50));
    expect(decideRole).toHaveBeenCalledTimes(1);
    expect(d.startDaemon).not.toHaveBeenCalled();
    expect(d.connectLink).not.toHaveBeenCalled();
    await mgr.stop();
  });

  it("re-links after the daemon socket closes and fires onRelink", async () => {
    const first = fakeLink();
    const second = fakeLink();
    const onRelink = vi.fn();
    const connectLink = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const d = deps({
      decideRole: vi.fn(async () => ({ mode: "attach" as const, port: 9500, info: DAEMON_INFO })),
      connectLink,
      onRelink,
    });
    const mgr = new LinkManager(d);
    await mgr.start();
    expect(onRelink).not.toHaveBeenCalled();

    first.emitClose();
    await vi.waitFor(async () => {
      expect(await mgr.waitForLink(50)).toBe(second.client);
    });
    expect(onRelink).toHaveBeenCalledTimes(1);
    await mgr.stop();
  });

  it("waitForLink returns null after the timeout with no link", async () => {
    const d = deps({
      decideRole: vi.fn(async () => ({ mode: "attach" as const, port: 9500, info: DAEMON_INFO })),
      connectLink: vi.fn(async () => {
        throw new Error("nobody home");
      }),
    });
    const mgr = new LinkManager(d);
    void mgr.start();
    expect(await mgr.waitForLink(50)).toBeNull();
    await mgr.stop();
  });

  it("discards a link that resolves after stop (stop race)", async () => {
    const late = fakeLink();
    let resolveConnect: (l: DaemonLink) => void = () => {};
    const d = deps({
      decideRole: vi.fn(async () => ({ mode: "attach" as const, port: 9500, info: DAEMON_INFO })),
      connectLink: vi.fn(
        () =>
          new Promise<DaemonLink>((resolve) => {
            resolveConnect = resolve;
          })
      ),
    });
    const mgr = new LinkManager(d);
    const startP = mgr.start();
    await vi.waitFor(() => expect(d.connectLink).toHaveBeenCalled());

    expect(await mgr.handleStdioClosed()).toBe("exit");
    resolveConnect(late); // in-flight connect resolves AFTER teardown
    await startP;

    expect(late.close).toHaveBeenCalled();
    expect(await mgr.waitForLink(50)).toBeNull();
  });

  it("closes the started daemon when the loopback connect fails, then recovers", async () => {
    const firstHandle = fakeHandle(9505);
    const secondHandle = fakeHandle(9506);
    const link = fakeLink();
    const startDaemon = vi.fn().mockResolvedValueOnce(firstHandle).mockResolvedValue(secondHandle);
    const connectLink = vi
      .fn()
      .mockRejectedValueOnce(new Error("loopback refused"))
      .mockResolvedValue(link);
    const d = deps({
      decideRole: vi.fn(async () => ({ mode: "host" as const })),
      startDaemon,
      connectLink,
    });
    const mgr = new LinkManager(d);
    await mgr.start();

    expect(firstHandle.close).toHaveBeenCalled(); // failed-loopback daemon torn down
    expect(mgr.isHosting()).toBe(true); // recovered on the retry
    expect(await mgr.waitForLink(100)).toBe(link.client);
    await mgr.stop();
    expect(secondHandle.close).toHaveBeenCalled();
  });

  it("re-attaches to the already-hosted daemon instead of starting a second one when bind races the loopback drop", async () => {
    const link1 = fakeLink();
    const link2 = fakeLink();
    const handle = fakeHandle(9501);
    const connectLink = vi.fn().mockResolvedValueOnce(link1).mockResolvedValueOnce(link2);
    const d = deps({
      decideRole: vi.fn(async () => ({ mode: "host" as const })),
      startDaemon: vi.fn(async () => handle),
      connectLink,
    });
    const mgr = new LinkManager(d);
    await mgr.start();
    expect(mgr.isHosting()).toBe(true);
    expect(d.startDaemon).toHaveBeenCalledTimes(1);

    // Loopback link drops; decideRole is still "bind" (own-daemon probe
    // timed out), but this.daemon is already set — must re-attach, not
    // start a second in-process daemon.
    link1.emitClose();
    await vi.waitFor(async () => {
      expect(await mgr.waitForLink(50)).toBe(link2.client);
    });

    expect(d.startDaemon).toHaveBeenCalledTimes(1); // never called a second time
    expect(connectLink).toHaveBeenCalledTimes(2);
    expect(connectLink).toHaveBeenNthCalledWith(2, 9501); // re-attached to the existing daemon
    await mgr.stop();
  });

  it("handleStdioClosed: exit when not hosting, linger when hosting with other agents", async () => {
    const link = fakeLink();
    const attached = deps({
      decideRole: vi.fn(async () => ({ mode: "attach" as const, port: 9500, info: DAEMON_INFO })),
      connectLink: vi.fn(async () => link),
    });
    const attachedMgr = new LinkManager(attached);
    await attachedMgr.start();
    expect(await attachedMgr.handleStdioClosed()).toBe("exit");

    const hostLink = fakeLink();
    const hosting = deps({
      decideRole: vi.fn(async () => ({ mode: "host" as const })),
      startDaemon: vi.fn(async () => fakeHandle(9503, 2)), // self + one other
      connectLink: vi.fn(async () => hostLink),
    });
    const hostingMgr = new LinkManager(hosting);
    await hostingMgr.start();
    expect(await hostingMgr.handleStdioClosed()).toBe("linger");
    expect(hostLink.close).toHaveBeenCalled(); // own loopback released
  });

  it("a hosting shim re-attaches to its own daemon even if decideRole would say foreign", async () => {
    const first = fakeLink();
    const second = fakeLink();
    const decideRole = vi
      .fn()
      .mockResolvedValueOnce({ mode: "host" as const })
      .mockResolvedValue({ mode: "foreign" as const, port: 9500 });
    const connectLink = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const mgr = new LinkManager(deps({ decideRole, connectLink }));
    await mgr.start();
    first.emitClose(); // own loopback dropped while our daemon is stalled
    await vi.waitFor(() => expect(connectLink).toHaveBeenCalledTimes(2));
    expect(await mgr.waitForLink(100)).toBe(second.client);
    expect(mgr.blockedReason()).toBeNull();
    expect(decideRole).toHaveBeenCalledTimes(1);
    await mgr.stop();
  });

  it("takes over on HANDOVER_STATE: acks, imports, binds once the port frees, links loopback", async () => {
    let control: ((msg: HandoverMessage) => void) | null = null;
    const remote = {
      ...fakeLink(),
      onControl: (cb: (msg: HandoverMessage) => void) => {
        control = cb;
      },
      sendControl: vi.fn(),
    };
    const loopback = fakeLink();
    let releasedCb: ((closed: Promise<void>) => void) | null = null;
    const handle = {
      ...fakeHandle(9500),
      onHandedOver: (cb: (closed: Promise<void>) => void) => {
        releasedCb = cb;
      },
    } as unknown as DaemonHandle;
    const startDaemon = vi
      .fn()
      .mockResolvedValueOnce({ mode: "busy" as const })
      .mockResolvedValueOnce({ mode: "busy" as const })
      .mockResolvedValue(handle);
    const importState = vi.fn();
    const onRelink = vi.fn();
    const mgr = new LinkManager(
      deps({
        decideRole: vi.fn(async () => ({ mode: "attach" as const, port: 9500, info: DAEMON_INFO })),
        connectLink: vi.fn().mockResolvedValueOnce(remote).mockResolvedValueOnce(loopback),
        startDaemon,
        importState,
        onRelink,
      })
    );
    await mgr.start();
    expect(mgr.isHosting()).toBe(false);

    const sessions = [{ sessionId: "s1", label: "a", targetFileId: null }];
    const plans = [
      {
        id: "plan_0000abcd",
        sessionId: "s1",
        fileId: "f1",
        fileName: "One",
        op: "rename_layers",
        params: {},
        plan: {
          nodeIds: [],
          pageIds: [],
          summary: "",
          sample: [],
          fingerprint: "x",
          nodeFingerprints: {},
        },
        createdAt: 1,
      },
    ];
    control!({ type: "HANDOVER_OFFER" });
    control!({ type: "HANDOVER_STATE", sessions, plans });

    await vi.waitFor(() => expect(mgr.isHosting()).toBe(true));
    await vi.waitFor(async () => expect(await mgr.waitForLink(10)).toBe(loopback.client));
    expect(importState).toHaveBeenCalledWith(sessions, plans);
    expect(remote.sendControl).toHaveBeenCalledWith({ type: "HANDOVER_DONE" });
    expect(startDaemon).toHaveBeenCalledTimes(3);
    expect(remote.close).toHaveBeenCalled();
    expect(onRelink).toHaveBeenCalledTimes(1);

    // Later handing the role on again clears hosting.
    releasedCb!(Promise.resolve());
    expect(mgr.isHosting()).toBe(false);
    await mgr.stop();
  });

  it("sends the session label to the current link and again to every new link", async () => {
    const first = { ...fakeLink(), sendControl: vi.fn() };
    const second = { ...fakeLink(), sendControl: vi.fn() };
    let closeFirst: (() => void) | null = null;
    first.onClose = (cb) => {
      closeFirst = cb;
    };
    const mgr = new LinkManager(
      deps({
        decideRole: vi.fn(async () => ({ mode: "attach" as const, port: 9500, info: DAEMON_INFO })),
        connectLink: vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second),
      })
    );
    await mgr.start();
    const update = {
      type: "SESSION_LABEL" as const,
      label: "Claude (Steve)",
      clientSupportsElicitation: false,
    };
    mgr.setSessionInfo(update);
    expect(first.sendControl).toHaveBeenCalledWith(update);

    closeFirst!();
    await vi.waitFor(async () => expect(await mgr.waitForLink(10)).toBe(second.client));
    expect(second.sendControl).toHaveBeenCalledWith(update);
    await mgr.stop();
  });
});
