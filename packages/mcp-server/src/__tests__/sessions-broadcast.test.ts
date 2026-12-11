import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { createRunOperationMessage } from "@pluginos/shared";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";
import { SessionRegistry } from "../sessions/session-registry.js";

// Port 9861 only (never the live 9499-9510 range).
const PORT = 9861;

type Frame = {
  type: string;
  sessions?: Array<{ label: string; targetsThisFile: boolean; activity: string | null }>;
  lastEdit?: { label: string; at: string; revertable: boolean } | null;
  id?: string;
  operation?: string;
};

interface MockFile {
  ws: WebSocket;
  frames: Frame[];
  sessionFrames: () => Frame[];
  last: () => Frame;
}

async function connectFile(id: string, name: string): Promise<MockFile> {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const frames: Frame[] = [];
  ws.on("message", (raw) => frames.push(JSON.parse(raw.toString()) as Frame));
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ type: "status", fileId: id, fileName: name, currentPage: "P" }));
  return {
    ws,
    frames,
    sessionFrames: () => frames.filter((f) => f.type === "SESSIONS"),
    last: () => frames.filter((f) => f.type === "SESSIONS").at(-1)!,
  };
}

const settle = () => new Promise((r) => setTimeout(r, 40));

describe("SESSIONS broadcast", () => {
  let bridge: WebSocketPluginBridge | null = null;
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of sockets) s.terminate();
    sockets.length = 0;
    if (bridge) await bridge.close();
    bridge = null;
  });

  async function setup() {
    const registry = new SessionRegistry();
    bridge = new WebSocketPluginBridge({ portRange: [PORT, PORT], heartbeatMs: 0, registry });
    await bridge.start();
    const a = await connectFile("fa", "File A");
    const b = await connectFile("fb", "File B");
    sockets.push(a.ws, b.ws);
    while (!bridge.isConnected("fa") || !bridge.isConnected("fb"))
      await new Promise((r) => setTimeout(r, 10));
    await settle();
    return { registry, a, b };
  }

  it("attaching a second session sends SESSIONS to every file socket, targetsThisFile per file", async () => {
    const { registry, a, b } = await setup();
    const s1 = registry.create("Claude Code");
    registry.setTarget(s1.id, "fa", "File A");
    const s2 = registry.create("Claude Code");
    registry.setTarget(s2.id, "fb", "File B");
    await settle();

    expect(a.last().sessions).toEqual([
      { label: "Claude Code", targetsThisFile: true, activity: "idle" },
      { label: "Claude Code", targetsThisFile: false, activity: "idle" },
    ]);
    expect(b.last().sessions).toEqual([
      { label: "Claude Code", targetsThisFile: false, activity: "idle" },
      { label: "Claude Code", targetsThisFile: true, activity: "idle" },
    ]);
    expect(a.last().lastEdit).toBeNull();
  });

  it("detach and target change broadcast too", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("One");
    await settle();
    expect(a.last().sessions).toHaveLength(1);
    registry.setTarget(s1.id, "fa", "File A");
    await settle();
    expect(a.last().sessions![0]!.targetsThisFile).toBe(true);
    registry.remove(s1.id);
    await settle();
    expect(a.last().sessions).toEqual([]);
  });

  it("a newly connected file gets the current sessions", async () => {
    const { registry } = await setup();
    registry.create("One");
    await settle();
    const c = await connectFile("fc", "File C");
    sockets.push(c.ws);
    await settle();
    expect(c.last().sessions).toHaveLength(1);
  });

  it("shows the op name while a call runs (read or write) and idle after", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    registry.setTarget(s1.id, "fa", "File A");
    await settle();
    let release: (() => void) | null = null;
    a.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as Frame;
      if (m.type !== "run_operation") return;
      release = () =>
        a.ws.send(JSON.stringify({ type: "result", id: m.id, success: true, result: {} }));
    });
    const call = bridge!.sendAndWait(
      createRunOperationMessage("audit_motion", {}, { id: s1.id, label: "Claude Code" }),
      3000,
      "fa",
      "read"
    );
    await settle();
    expect(a.last().sessions![0]!.activity).toBe("audit_motion");
    release!();
    await call;
    await settle();
    expect(a.last().sessions![0]!.activity).toBe("idle");
  });

  it("a write with a journal_entry sets lastEdit on that file only", async () => {
    const { registry, a, b } = await setup();
    const s1 = registry.create("Claude (Steve)");
    registry.setTarget(s1.id, "fa", "File A");
    a.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as Frame;
      if (m.type !== "run_operation") return;
      a.ws.send(
        JSON.stringify({
          type: "result",
          id: m.id,
          success: true,
          result: { ok: true, journal_entry: `${s1.id}/1` },
        })
      );
    });
    const before = Date.now();
    await bridge!.sendAndWait(
      createRunOperationMessage("rename", {}, { id: s1.id, label: "Claude (Steve)" }),
      3000,
      "fa",
      "write"
    );
    await settle();
    const le = a.last().lastEdit!;
    expect(le.label).toBe("Claude (Steve)");
    expect(le.revertable).toBe(true);
    expect(Date.parse(le.at)).toBeGreaterThanOrEqual(before);
    expect(b.last().lastEdit).toBeNull();
  });

  it("execute_figma meta.journal_entry counts as a journal commit", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    a.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as Frame;
      if (m.type !== "execute") return;
      a.ws.send(
        JSON.stringify({
          type: "result",
          id: m.id,
          success: true,
          result: 1,
          meta: { journal_entry: `${s1.id}/2` },
        })
      );
    });
    const { createExecuteMessage } = await import("@pluginos/shared");
    await bridge!.sendAndWait(
      createExecuteMessage("return 1", 3000, { id: s1.id, label: "Claude Code" }),
      3000,
      "fa",
      "write"
    );
    await settle();
    expect(a.last().lastEdit?.label).toBe("Claude Code");
  });

  it("a write without a journal entry leaves lastEdit alone", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    a.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as Frame;
      if (m.type === "run_operation")
        a.ws.send(JSON.stringify({ type: "result", id: m.id, success: true, result: {} }));
    });
    await bridge!.sendAndWait(
      createRunOperationMessage("noop", {}, { id: s1.id, label: "Claude Code" }),
      3000,
      "fa",
      "write"
    );
    await settle();
    expect(a.last().lastEdit).toBeNull();
  });

  it("coalesces a burst of changes into one frame and skips identical frames", async () => {
    const { registry, a } = await setup();
    const before = a.sessionFrames().length;
    for (let i = 0; i < 5; i++) registry.create(`S${i}`);
    await settle();
    expect(a.sessionFrames().length).toBe(before + 1);
    registry.setTarget("missing", null);
    await settle();
    expect(a.sessionFrames().length).toBe(before + 1);
  });
});
