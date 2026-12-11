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

/** Wait until `cond` holds (polling), or fail after 2 s. */
async function until(cond: () => boolean, what = "condition"): Promise<void> {
  const end = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
/** Only for "nothing more arrives" checks: a positive wait always polls. */
const flush = () => new Promise((r) => setTimeout(r, 30));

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
    await until(() => bridge!.isConnected("fa") && bridge!.isConnected("fb"), "both files");
    await until(() => a.sessionFrames().length > 0 && b.sessionFrames().length > 0, "first frames");
    return { registry, a, b };
  }

  it("attaching a second session sends SESSIONS to every file socket, targetsThisFile per file", async () => {
    const { registry, a, b } = await setup();
    const s1 = registry.create("Claude Code");
    registry.setTarget(s1.id, "fa", "File A");
    const s2 = registry.create("Claude Code");
    registry.setTarget(s2.id, "fb", "File B");
    await until(() => a.last().sessions?.length === 2 && b.last().sessions?.length === 2, "frames");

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
    await until(() => a.last().sessions?.length === 1, "attach frame");
    registry.setTarget(s1.id, "fa", "File A");
    await until(() => a.last().sessions![0]?.targetsThisFile === true, "target frame");
    registry.remove(s1.id);
    await until(() => a.last().sessions?.length === 0, "detach frame");
  });

  it("a newly connected file gets the current sessions", async () => {
    const { registry } = await setup();
    registry.create("One");
    const c = await connectFile("fc", "File C");
    sockets.push(c.ws);
    await until(
      () => c.sessionFrames().length > 0 && c.last().sessions?.length === 1,
      "file C frame"
    );
  });

  it("shows the op name while a call runs (read or write) and idle after", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    registry.setTarget(s1.id, "fa", "File A");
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
    await until(() => a.last().sessions?.[0]?.activity === "audit_motion", "running frame");
    release!();
    await call;
    await until(() => a.last().sessions?.[0]?.activity === "idle", "idle frame");
  });

  /** A plugin that answers every run_operation/execute on `file` with `reply(frame)`. */
  const answer = (file: MockFile, reply: (m: Frame) => Record<string, unknown>) =>
    file.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as Frame;
      if (m.type === "run_operation" || m.type === "execute")
        file.ws.send(JSON.stringify({ type: "result", id: m.id, success: true, ...reply(m) }));
    });

  const write = (op: string, id: string, label: string, file = "fa") =>
    bridge!.sendAndWait(createRunOperationMessage(op, {}, { id, label }), 3000, file, "write");

  it("a write with a journal_entry sets lastEdit on that file only", async () => {
    const { registry, a, b } = await setup();
    const s1 = registry.create("Claude (Steve)");
    registry.setTarget(s1.id, "fa", "File A");
    answer(a, () => ({ result: { ok: true, journal_entry: `${s1.id}/1` } }));
    const before = Date.now();
    await write("rename", s1.id, "Claude (Steve)");
    await until(() => a.last().lastEdit !== null, "lastEdit frame");
    const le = a.last().lastEdit!;
    expect(le.label).toBe("Claude (Steve)");
    expect(le.revertable).toBe(true);
    expect(Date.parse(le.at)).toBeGreaterThanOrEqual(before);
    expect(JSON.stringify(a.last())).not.toContain(`${s1.id}/1`);
    expect(b.last().lastEdit).toBeNull();
  });

  it("execute_figma meta.journal_entry counts as a journal commit", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    answer(a, () => ({ result: 1, meta: { journal_entry: `${s1.id}/2` } }));
    const { createExecuteMessage } = await import("@pluginos/shared");
    await bridge!.sendAndWait(
      createExecuteMessage("return 1", 3000, { id: s1.id, label: "Claude Code" }),
      3000,
      "fa",
      "write"
    );
    await until(() => a.last().lastEdit?.label === "Claude Code", "lastEdit frame");
  });

  it("a write without a journal entry leaves lastEdit alone", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    answer(a, () => ({ result: {} }));
    await write("noop", s1.id, "Claude Code");
    await flush();
    expect(a.last().lastEdit).toBeNull();
  });

  it("a revert naming the entry id makes lastEdit not revertable", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    answer(a, (m) =>
      m.operation === "revert"
        ? { result: { reverted: [`${s1.id}/1`] } }
        : { result: { journal_entry: `${s1.id}/1` } }
    );
    await write("rename", s1.id, "Claude Code");
    await until(() => a.last().lastEdit?.revertable === true, "revertable frame");
    await write("revert", s1.id, "Claude Code");
    await until(() => a.last().lastEdit?.revertable === false, "not revertable frame");
  });

  it("a revert naming a different id leaves revertable true", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    answer(a, (m) =>
      m.operation === "revert"
        ? { result: { reverted: [`${s1.id}/9`] } }
        : { result: { journal_entry: `${s1.id}/1` } }
    );
    await write("rename", s1.id, "Claude Code");
    await until(() => a.last().lastEdit?.revertable === true, "revertable frame");
    await write("revert", s1.id, "Claude Code");
    await flush();
    expect(a.last().lastEdit?.revertable).toBe(true);
  });

  it("lastEdit is dropped when the file's plugin socket closes", async () => {
    const { registry, a } = await setup();
    const s1 = registry.create("Claude Code");
    answer(a, () => ({ result: { journal_entry: `${s1.id}/1` } }));
    await write("rename", s1.id, "Claude Code");
    await until(() => a.last().lastEdit !== null, "lastEdit frame");
    a.ws.close();
    await until(() => !bridge!.isConnected("fa"), "close");
    const again = await connectFile("fa", "File A");
    sockets.push(again.ws);
    await until(() => again.sessionFrames().length > 0, "frame after reopen");
    expect(again.last().lastEdit).toBeNull();
  });

  it("with no file id, the file the write was sent to is credited even if another connects meanwhile", async () => {
    const registry_ = new SessionRegistry();
    bridge = new WebSocketPluginBridge({
      portRange: [PORT, PORT],
      heartbeatMs: 0,
      registry: registry_,
    });
    await bridge.start();
    const only = await connectFile("fx", "Only");
    sockets.push(only.ws);
    await until(() => bridge!.isConnected("fx") && only.sessionFrames().length > 0, "file");
    const s1 = registry_.create("Claude Code");
    let late: MockFile | null = null;
    // The plugin answers only after a second file has connected: the lone-file
    // rule no longer holds when the result comes back.
    only.ws.on("message", async (raw) => {
      const m = JSON.parse(raw.toString()) as Frame;
      if (m.type !== "run_operation") return;
      late = await connectFile("fy", "Late");
      sockets.push(late.ws);
      await until(() => bridge!.isConnected("fy"), "late file");
      only.ws.send(
        JSON.stringify({
          type: "result",
          id: m.id,
          success: true,
          result: { journal_entry: `${s1.id}/1` },
        })
      );
    });
    await bridge.sendAndWait(
      createRunOperationMessage("rename", {}, { id: s1.id, label: "Claude Code" }),
      3000,
      undefined,
      "write"
    );
    await until(() => only.last().lastEdit?.label === "Claude Code", "lastEdit frame");
    await flush();
    expect(late!.last().lastEdit ?? null).toBeNull();
  });

  it("coalesces a burst of changes into one frame and skips identical frames", async () => {
    const { registry, a } = await setup();
    const before = a.sessionFrames().length;
    for (let i = 0; i < 5; i++) registry.create(`S${i}`);
    await until(() => a.sessionFrames().length > before, "burst frame");
    await flush();
    expect(a.sessionFrames().length).toBe(before + 1);
    registry.setTarget("missing", null);
    await flush();
    expect(a.sessionFrames().length).toBe(before + 1);
  });
});
