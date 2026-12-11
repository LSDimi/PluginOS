import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { createRunOperationMessage, createExecuteMessage } from "@pluginos/shared";
import { WebSocketPluginBridge } from "../WebSocketPluginBridge.js";

// Port 9871 only (never the live 9499-9510 range).
const PORT = 9871;

type Frame = {
  type: string;
  id?: string;
  op?: string;
  label?: string;
  status?: string;
  error?: string;
  durationMs?: number;
  params?: unknown;
};

async function connectFile(id: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
  const frames: Frame[] = [];
  ws.on("message", (raw) => frames.push(JSON.parse(raw.toString()) as Frame));
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ type: "status", fileId: id, fileName: id, currentPage: "P" }));
  const telemetry = () => frames.filter((f) => f.type === "OP_START" || f.type === "OP_END");
  return { ws, frames, telemetry };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
const flush = () => new Promise((r) => setTimeout(r, 40));
const SESSION = { id: "s1", label: "Claude Code" };

describe("OP_START / OP_END telemetry", () => {
  let bridge: WebSocketPluginBridge | null = null;
  const sockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of sockets) s.terminate();
    sockets.length = 0;
    if (bridge) await bridge.close();
    bridge = null;
  });

  async function setup() {
    bridge = new WebSocketPluginBridge({ portRange: [PORT, PORT], heartbeatMs: 0 });
    await bridge.start();
    const a = await connectFile("fa");
    const b = await connectFile("fb");
    sockets.push(a.ws, b.ws);
    await until(() => bridge!.isConnected("fa") && bridge!.isConnected("fb"), "both files");
    return { a, b };
  }

  const reply = (f: { ws: WebSocket }, body: Record<string, unknown>) =>
    f.ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString()) as Frame;
      if (m.type === "run_operation" || m.type === "execute")
        f.ws.send(JSON.stringify({ type: "result", id: m.id, ...body }));
    });

  it("sends START then END to the target file only, without params or code", async () => {
    const { a, b } = await setup();
    reply(a, { success: true, result: {} });
    await bridge!.sendAndWait(
      createRunOperationMessage("audit_motion", { secret: "x" }, SESSION),
      3000,
      "fa",
      "read"
    );
    await until(() => a.telemetry().length === 2, "start+end");
    const [s, e] = a.telemetry();
    expect(s).toEqual({ type: "OP_START", op: "audit_motion", label: "Claude Code", params: {} });
    expect(e).toMatchObject({ type: "OP_END", op: "audit_motion", status: "ok" });
    expect(typeof e!.durationMs).toBe("number");
    expect(JSON.stringify(a.telemetry())).not.toContain("secret");
    await flush();
    expect(b.telemetry()).toEqual([]);
  });

  it("execute_figma is named execute_figma and never leaks the code", async () => {
    const { a } = await setup();
    reply(a, { success: true, result: 1 });
    await bridge!.sendAndWait(
      createExecuteMessage("figma.root.name = 'TOPSECRET'", 3000, SESSION, true, true),
      3000,
      "fa",
      "read"
    );
    await until(() => a.telemetry().length === 2, "start+end");
    expect(a.telemetry()[0]).toMatchObject({ op: "execute_figma" });
    expect(JSON.stringify(a.telemetry())).not.toContain("TOPSECRET");
  });

  it("a failed result sends OP_END status error with the error text", async () => {
    const { a, b } = await setup();
    reply(a, { success: false, error: "boom" });
    await bridge!.sendAndWait(createRunOperationMessage("x_op", {}, SESSION), 3000, "fa", "read");
    await until(() => a.telemetry().length === 2, "start+end");
    expect(a.telemetry()[1]).toMatchObject({ type: "OP_END", status: "error", error: "boom" });
    await flush();
    expect(b.telemetry()).toEqual([]);
  });

  it("an execute_figma error sends only the first line, capped at 120 chars", async () => {
    const { a } = await setup();
    reply(a, {
      success: false,
      error: `SyntaxError: ${"x".repeat(300)}\nfigma.root.name = 'TOPSECRET'`,
    });
    await bridge!.sendAndWait(
      createExecuteMessage("code", 3000, SESSION, true, true),
      3000,
      "fa",
      "read"
    );
    await until(() => a.telemetry().length === 2, "start+end");
    const err = a.telemetry()[1]!.error!;
    expect(err.length).toBe(120);
    expect(err).not.toContain("TOPSECRET");
  });

  it("a timeout sends OP_END status error", async () => {
    const { a, b } = await setup();
    await expect(
      bridge!.sendAndWait(createRunOperationMessage("slow_op", {}, SESSION), 100, "fa", "read")
    ).rejects.toThrow(/No response or progress for 100 ms/);
    await until(() => a.telemetry().length === 2, "start+end");
    expect(a.telemetry()[1]).toMatchObject({ type: "OP_END", op: "slow_op", status: "error" });
    expect(b.telemetry()).toEqual([]);
  });

  it("a disconnect mid-call sends no further frames to another file", async () => {
    const { a, b } = await setup();
    const call = bridge!.sendAndWait(
      createRunOperationMessage("gone_op", {}, SESSION),
      3000,
      "fa",
      "read"
    );
    await until(() => a.telemetry().length === 1, "start");
    a.ws.terminate();
    await expect(call).rejects.toThrow(/disconnected/);
    await flush();
    expect(b.telemetry()).toEqual([]);
  });

  it("internal requests send nothing", async () => {
    const { a } = await setup();
    reply(a, { success: true, result: {} });
    await bridge!.sendAndWait(
      createRunOperationMessage("__list_operations", {}, SESSION),
      3000,
      "fa",
      "read"
    );
    await flush();
    expect(a.telemetry()).toEqual([]);
  });
});
