import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";
import { SessionRegistry } from "../sessions/session-registry.js";

interface Mock {
  ws: WebSocket;
  msgs: Record<string, unknown>[];
}

async function connect(port: number): Promise<Mock> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const msgs: Record<string, unknown>[] = [];
  ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
  await new Promise<void>((r, j) => {
    ws.on("open", () => r());
    ws.on("error", j);
  });
  return { ws, msgs };
}

function status(fileId: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "status",
    fileId,
    fileName: `name-${fileId}`,
    currentPage: "Page 1",
    editorType: "figma",
    visibility: "visible",
    lastUserActivityAt: 1,
    ...extra,
  });
}

async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("bridge files by id", () => {
  let bridge: WebSocketPluginBridge;
  const clients: Mock[] = [];
  const open = async (port: number) => {
    const c = await connect(port);
    clients.push(c);
    return c;
  };

  afterEach(async () => {
    for (const c of clients.splice(0)) c.ws.close();
    await bridge?.close();
  });

  it("keeps two files with distinct ids as two entries", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9790, 9790] });
    const port = await bridge.start();
    const a = await open(port);
    const b = await open(port);
    a.ws.send(status("syn_a"));
    b.ws.send(status("syn_b"));
    await until(() => bridge.listFiles().length === 2);
    expect(bridge.getStatus().connectedFiles).toBe(2);
    expect(
      bridge
        .listFiles()
        .map((f) => f.fileId)
        .sort()
    ).toEqual(["syn_a", "syn_b"]);
  });

  it("duplicate id restamps the newer file", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9791, 9791] });
    const port = await bridge.start();
    const one = await open(port);
    const two = await open(port);
    one.ws.send(status("syn_dup"));
    await until(() => bridge.listFiles().length === 1);
    two.ws.send(status("syn_dup"));
    await until(() => two.msgs.some((m) => m.type === "restamp"));
    expect(two.msgs.find((m) => m.type === "restamp")).toMatchObject({
      type: "restamp",
      reason: "duplicate_id",
    });
    expect(bridge.listFiles()).toHaveLength(1);
    two.ws.send(JSON.stringify({ type: "restamped", oldId: "syn_dup", newId: "syn_new" }));
    two.ws.send(status("syn_new"));
    await until(() => bridge.listFiles().length === 2);
    expect(
      bridge
        .listFiles()
        .map((f) => f.fileId)
        .sort()
    ).toEqual(["syn_dup", "syn_new"]);
    // The original keeps its id and socket.
    await expect(
      Promise.race([
        bridge.sendAndWait({ id: "r1", type: "execute", code: "1" } as never, 1000, "syn_dup"),
        new Promise((r) => setTimeout(() => r("sent"), 100)),
      ])
    ).resolves.toBe("sent");
    expect(one.msgs.some((m) => m.id === "r1")).toBe(true);
  });

  it("restamped with an unchanged id is terminal: latch kept, one error frame", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9796, 9796] });
    const port = await bridge.start();
    const one = await open(port);
    const two = await open(port);
    one.ws.send(status("realkey"));
    await until(() => bridge.listFiles().length === 1);
    two.ws.send(status("realkey"));
    await until(() => two.msgs.some((m) => m.type === "restamp"));
    two.ws.send(JSON.stringify({ type: "restamped", oldId: "realkey", newId: "realkey" }));
    await until(() => two.msgs.some((m) => m.type === "error"));
    // Later statuses must neither re-trigger restamp nor repeat the error.
    two.ws.send(status("realkey"));
    two.ws.send(JSON.stringify({ type: "restamped", oldId: "realkey", newId: "realkey" }));
    two.ws.send(status("realkey"));
    await new Promise((r) => setTimeout(r, 100));
    expect(two.msgs.filter((m) => m.type === "restamp")).toHaveLength(1);
    const errors = two.msgs.filter((m) => m.type === "error");
    expect(errors).toHaveLength(1);
    expect(String(errors[0].message)).toMatch(/open twice/);
    expect(String(errors[0].message)).toMatch(/[Cc]lose the duplicate Figma tab/);
    expect(String(errors[0].message)).not.toMatch(/kill/i);
    expect(bridge.listFiles()).toHaveLength(1);
  });

  it("an empty fileId gets an error frame and is never listed", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9792, 9792] });
    const port = await bridge.start();
    const c = await open(port);
    c.ws.send(status(""));
    await until(() => c.msgs.some((m) => m.type === "error"));
    expect(bridge.listFiles()).toHaveLength(0);
    expect(JSON.stringify(bridge.listFiles())).not.toContain("unknown");
  });

  it("hidden visibility marks the file background", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9793, 9793] });
    const port = await bridge.start();
    const c = await open(port);
    c.ws.send(status("syn_bg", { visibility: "hidden" }));
    await until(() => bridge.listFiles().length === 1);
    expect(bridge.listFiles()[0].background).toBe(true);
    c.ws.send(status("syn_bg", { visibility: "visible" }));
    await until(() => bridge.listFiles()[0].background === false);
  });

  it("a silent file goes stale but stays listed; a pong clears it", async () => {
    bridge = new WebSocketPluginBridge({
      portRange: [9794, 9794],
      heartbeatMs: 50,
      staleAfterMs: 200,
    });
    const port = await bridge.start();
    const c = await open(port);
    c.ws.send(status("syn_s"));
    await until(() => bridge.listFiles().length === 1);
    expect(bridge.listFiles()[0].stale).toBe(false);
    await until(() => c.msgs.some((m) => m.type === "ping"));
    await new Promise((r) => setTimeout(r, 300));
    expect(bridge.listFiles()).toHaveLength(1);
    expect(bridge.listFiles()[0].stale).toBe(true);
    c.ws.send(JSON.stringify({ type: "pong", t: 1 }));
    await until(() => bridge.listFiles()[0].stale === false);
  });

  it("reports who targets a file via the registry", async () => {
    const registry = new SessionRegistry();
    bridge = new WebSocketPluginBridge({ portRange: [9795, 9795], registry });
    const port = await bridge.start();
    const c = await open(port);
    c.ws.send(status("syn_t"));
    await until(() => bridge.listFiles().length === 1);
    const s = registry.create("Session A");
    s.targetFileId = "syn_t";
    expect(bridge.listFiles()[0].targetedBy).toEqual([s.label]);
  });

  it("sendAndWait with an unknown id says reconnecting and lists no other file", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9796, 9796] });
    const port = await bridge.start();
    const c = await open(port);
    c.ws.send(status("syn_k"));
    await until(() => bridge.listFiles().length === 1);
    const err = await bridge
      .sendAndWait({ id: "x", type: "execute", code: "1" } as never, 1000, "unknown-id")
      .catch((e: Error) => e);
    expect((err as Error).message).toMatch(/"unknown-id" is not connected right now/);
    expect((err as Error).message).not.toContain("name-syn_k");
  });

  it("listFiles carries the plugin's features; a status without them means none (old plugin)", async () => {
    bridge = new WebSocketPluginBridge({ portRange: [9797, 9797] });
    const port = await bridge.start();
    const a = await open(port);
    const b = await open(port);
    a.ws.send(status("syn_new", { features: ["safe-writes"] }));
    b.ws.send(status("syn_old"));
    await until(() => bridge.listFiles().length === 2);
    const byId = new Map(bridge.listFiles().map((f) => [f.fileId, f]));
    expect(byId.get("syn_new")!.features).toEqual(["safe-writes"]);
    expect(byId.get("syn_old")!.features).toEqual([]);
  });
});
