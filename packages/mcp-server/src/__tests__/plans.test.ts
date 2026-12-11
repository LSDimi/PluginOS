import { describe, it, expect, vi } from "vitest";
import type { FileInfo, IPluginBridge, PlanPayload } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PlanStore } from "../plans.js";
import { createPluginOSServer, HANDING_OVER_TEXT } from "../server.js";
import { WriteNotStartedError } from "../write-queue.js";
import { SessionRegistry } from "../sessions/session-registry.js";

const PAYLOAD: PlanPayload = {
  nodeIds: ["1:1", "1:2"],
  pageIds: ["0:1", "0:2"],
  summary: "Rename 2 layers on 2 pages.",
  sample: [{ id: "1:1" }],
  fingerprint: "abcd1234",
  nodeFingerprints: { "1:1": "a", "1:2": "b" },
};

function store(start = 1_000) {
  let now = start;
  const s = new PlanStore(() => now);
  return { s, advance: (ms: number) => (now += ms) };
}

describe("PlanStore", () => {
  it("plan ids are plan_ + 8 hex", () => {
    const { s } = store();
    expect(s.create("s1", "f1", "rename_layers", { prefix: "x" }, PAYLOAD)).toMatch(
      /^plan_[0-9a-f]{8}$/
    );
  });

  it("take within 10 min returns the plan", () => {
    const { s, advance } = store();
    const id = s.create("s1", "f1", "rename_layers", { prefix: "x" }, PAYLOAD);
    advance(599_999);
    const p = s.take(id, "s1");
    expect(p).not.toBe("expired");
    expect(p).not.toBe("missing");
    if (typeof p === "string") return;
    expect(p.op).toBe("rename_layers");
    expect(p.fileId).toBe("f1");
    expect(p.params).toEqual({ prefix: "x" });
    expect(p.plan.fingerprint).toBe("abcd1234");
  });

  it("at 600 001 ms the plan is expired", () => {
    const { s, advance } = store();
    const id = s.create("s1", "f1", "rename_layers", {}, PAYLOAD);
    advance(600_001);
    expect(s.take(id, "s1")).toBe("expired");
  });

  it("another session's take is missing (and leaves the plan for its owner)", () => {
    const { s } = store();
    const id = s.create("s1", "f1", "rename_layers", {}, PAYLOAD);
    expect(s.take(id, "s2")).toBe("missing");
    expect(typeof s.take(id, "s1")).toBe("object");
  });

  it("a second take is missing (single use)", () => {
    const { s } = store();
    const id = s.create("s1", "f1", "rename_layers", {}, PAYLOAD);
    expect(typeof s.take(id, "s1")).toBe("object");
    expect(s.take(id, "s1")).toBe("missing");
  });

  it("an unknown id is missing", () => {
    const { s } = store();
    expect(s.take("plan_00000000", "s1")).toBe("missing");
  });

  it("export/import carries plans with their age", () => {
    const a = store();
    const id = a.s.create("s1", "f1", "rename_layers", {}, PAYLOAD);
    a.advance(500_000);
    const exported = a.s.export();
    expect(exported).toHaveLength(1);

    let now = a.advance(0);
    const b = new PlanStore(() => now);
    b.import(JSON.parse(JSON.stringify(exported)));
    now += 100_001; // 600 001 ms after creation
    expect(b.take(id, "s1")).toBe("expired");

    const c = new PlanStore(() => a.advance(0));
    c.import(exported);
    expect(typeof c.take(id, "s1")).toBe("object");
  });

  it("export leaves out expired plans; import ignores malformed entries", () => {
    const { s, advance } = store();
    s.create("s1", "f1", "rename_layers", {}, PAYLOAD);
    advance(600_001);
    expect(s.export()).toEqual([]);
    const t = new PlanStore();
    t.import([{ nope: true } as never, null as never]);
    expect(t.export()).toEqual([]);
  });
});

// --- run_operation plan flow through the MCP server ---

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function file(fileId: string, fileName: string): FileInfo {
  return {
    fileId,
    fileName,
    currentPage: "Page 1",
    editorType: "figma",
    background: false,
    stale: false,
    lastUserActivityAt: 0,
    targetedBy: [],
  };
}

interface PlanningBridge {
  bridge: IPluginBridge;
  sent: Array<{ fileId?: string; msg: any }>;
  /** The connected files; replace to simulate (re)connections. */
  files: FileInfo[];
  /** Bridge connection id per file id. */
  conns: Map<string, number>;
  /** Set to make the next apply fail this way (then cleared). */
  failApply: null | { error: string } | { throws: Error };
}

/** A bridge whose plugin plans every write without `_apply` and applies with it. */
function planningBridge(files: FileInfo[]): PlanningBridge {
  const pb: PlanningBridge = {
    bridge: null as never,
    sent: [],
    files,
    conns: new Map(files.map((f, i) => [f.fileId, i + 1])),
    failApply: null,
  };
  pb.bridge = {
    sendAndWait: vi.fn(async (msg: any, _t: number, fileId?: string) => {
      pb.sent.push({ fileId, msg });
      if (msg.params?._apply && pb.failApply) {
        const fail = pb.failApply;
        pb.failApply = null;
        if ("throws" in fail) throw fail.throws;
        return { id: msg.id, type: "result", success: false, error: fail.error } as never;
      }
      const result = msg.params?._apply
        ? { renamed: 30, applied_in: fileId }
        : { _plan: PAYLOAD, _duration_ms: 1 };
      return { id: msg.id, type: "result", success: true, result } as never;
    }) as never,
    getStatus: vi.fn().mockReturnValue({ connected: true }) as never,
    listFiles: vi.fn(() => pb.files) as never,
    isConnected: vi.fn(() => true) as never,
    connectionId: (fileId: string) => pb.conns.get(fileId) ?? null,
  };
  return pb;
}

async function connect(bridge: IPluginBridge, plans: PlanStore, targetWaitMs?: number) {
  const registry = new SessionRegistry();
  const session = registry.create("test");
  const server = createPluginOSServer(bridge, session, registry, { plans, targetWaitMs });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return { client, session, registry };
}

async function call(client: Client, args: Record<string, unknown>, signal?: AbortSignal) {
  const res = (await client.callTool(
    { name: "run_operation", arguments: args },
    undefined,
    signal ? { signal } : undefined
  )) as ToolResult;
  return { isError: res.isError, text: res.content[0].text };
}

describe("run_operation plan_id", () => {
  it("a bulk write returns plan_id, summary, counts, sample and the review hint", async () => {
    const { bridge } = planningBridge([file("f1", "One")]);
    const { client } = await connect(bridge, new PlanStore());
    const r = await call(client, { name: "rename_layers", params: { prefix: "x" } });
    expect(r.isError).toBeFalsy();
    const out = JSON.parse(r.text);
    expect(out.plan_id).toMatch(/^plan_[0-9a-f]{8}$/);
    expect(out.summary).toBe(PAYLOAD.summary);
    expect(out.counts).toEqual({ nodes: 2, pages: 2 });
    expect(out.sample).toEqual(PAYLOAD.sample);
    expect(out._hint).toBe("Review, then run_operation({ plan_id }) to apply.");
    expect(out._plan).toBeUndefined();
    expect(out.fingerprint).toBeUndefined();
  });

  it("run_operation({ plan_id }) applies the planned op with _apply, once", async () => {
    const { bridge, sent } = planningBridge([file("f1", "One")]);
    const { client } = await connect(bridge, new PlanStore());
    const { plan_id } = JSON.parse(
      (await call(client, { name: "rename_layers", params: { prefix: "x" } })).text
    );
    const r = await call(client, { plan_id });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.text).renamed).toBe(30);
    const last = sent[sent.length - 1].msg;
    expect(last.operation).toBe("rename_layers");
    expect(last.params.prefix).toBe("x");
    expect(last.params._apply).toEqual({
      fingerprint: PAYLOAD.fingerprint,
      nodeFingerprints: PAYLOAD.nodeFingerprints,
    });

    const again = await call(client, { plan_id });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/^PLAN_NOT_FOUND/);
    expect(again.text).toMatch(/re-run/i);
  });

  it("an expired plan returns PLAN_EXPIRED with a hint to re-run", async () => {
    const { bridge } = planningBridge([file("f1", "One")]);
    let now = 0;
    const { client } = await connect(bridge, new PlanStore(() => now));
    const { plan_id } = JSON.parse(
      (await call(client, { name: "rename_layers", params: {} })).text
    );
    now += 600_001;
    const r = await call(client, { plan_id });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^PLAN_EXPIRED/);
    expect(r.text).toMatch(/re-run/i);
  });

  it("a plan applies to the file it was planned on, not the session's current target", async () => {
    const { bridge, sent } = planningBridge([file("f1", "One"), file("f2", "Two")]);
    const { client } = await connect(bridge, new PlanStore());
    const { plan_id } = JSON.parse(
      (await call(client, { name: "rename_layers", params: {}, file: "One" })).text
    );
    // The session moves on to another file before applying.
    expect(
      (await call(client, { name: "rename_layers", params: {}, file: "Two" })).isError
    ).toBeFalsy();
    const r = await call(client, { plan_id });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.text).applied_in).toBe("f1");
    expect(sent[sent.length - 1].fileId).toBe("f1");
  });

  it("another session cannot apply the plan", async () => {
    const { bridge } = planningBridge([file("f1", "One")]);
    const plans = new PlanStore();
    const a = await connect(bridge, plans);
    const b = await connect(bridge, plans);
    const { plan_id } = JSON.parse(
      (await call(a.client, { name: "rename_layers", params: {} })).text
    );
    const r = await call(b.client, { plan_id });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^PLAN_NOT_FOUND/);
    expect((await call(a.client, { plan_id })).isError).toBeFalsy();
  });

  it("run_operation without name or plan_id is an error", async () => {
    const { bridge } = planningBridge([file("f1", "One")]);
    const { client } = await connect(bridge, new PlanStore());
    const r = await call(client, {});
    expect(r.isError).toBe(true);
  });

  it("_apply from the agent is stripped: a named write is planned, never applied", async () => {
    const { bridge, sent } = planningBridge([file("f1", "One")]);
    const { client } = await connect(bridge, new PlanStore());
    const r = await call(client, {
      name: "rename_layers",
      params: { prefix: "x", _apply: { fingerprint: PAYLOAD.fingerprint } },
    });
    expect(JSON.parse(r.text).plan_id).toMatch(/^plan_/);
    expect(sent[0].msg.params).toEqual({ prefix: "x" });
  });

  it("PLAN_STALE from the plugin passes through without the 'Operation … failed' prefix", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client } = await connect(pb.bridge, new PlanStore());
    const { plan_id } = JSON.parse(
      (await call(client, { name: "rename_layers", params: {} })).text
    );
    const stale = "PLAN_STALE: 1 nodes differ from the plan (e.g. 1:1). Nothing was changed.";
    pb.failApply = { error: stale };
    const r = await call(client, { plan_id });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(stale);
  });
});

describe("run_operation plan_id: identity and restore", () => {
  async function planned(pb: PlanningBridge, plans = new PlanStore(), waitMs = 50) {
    const conn = await connect(pb.bridge, plans, waitMs);
    const { plan_id } = JSON.parse(
      (await call(conn.client, { name: "rename_layers", params: {} })).text
    );
    return { ...conn, plan_id: plan_id as string, plans };
  }

  it("a duplicate under the planned file's id (new connection, other name) gets nothing", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client, plan_id } = await planned(pb);
    pb.files = [file("f1", "One copy")];
    pb.conns.set("f1", 7);
    const r = await call(client, { plan_id });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^Nothing was changed\./);
    expect(r.text).toContain("One copy");
    expect(pb.sent.some((x) => x.msg.params?._apply)).toBe(false);
    // The plan is kept: back in the right file, it applies.
    pb.files = [file("f1", "One")];
    pb.conns.set("f1", 1);
    expect((await call(client, { plan_id })).isError).toBeFalsy();
  });

  it("same connection, renamed in place: the plan applies", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client, plan_id } = await planned(pb);
    pb.files = [file("f1", "One renamed")];
    expect((await call(client, { plan_id })).isError).toBeFalsy();
  });

  it("new connection, same name (plugin reload): the plan applies", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client, plan_id } = await planned(pb);
    pb.conns.set("f1", 9);
    expect((await call(client, { plan_id })).isError).toBeFalsy();
  });

  it("file not connected after the wait: error, plan kept", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client, plan_id } = await planned(pb);
    pb.files = [];
    const r = await call(client, { plan_id });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^Nothing was changed: .* not connected/);
    pb.files = [file("f1", "One")];
    expect((await call(client, { plan_id })).isError).toBeFalsy();
  });

  it("cancelled while waiting for the file: plan kept", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client, plan_id } = await planned(pb, new PlanStore(), 5_000);
    pb.files = [];
    const ac = new AbortController();
    const pending = call(client, { plan_id }, ac.signal).catch(() => "aborted");
    await new Promise((r) => setTimeout(r, 100));
    ac.abort();
    expect(await pending).toBe("aborted");
    // Give the server's handler time to notice the cancellation and restore.
    await new Promise((r) => setTimeout(r, 300));
    pb.files = [file("f1", "One")];
    expect((await call(client, { plan_id })).isError).toBeFalsy();
  });

  it("WriteNotStartedError (never sent): plan kept", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client, plan_id } = await planned(pb);
    pb.failApply = { throws: new WriteNotStartedError("queue wait timed out", "queue-timeout") };
    const r = await call(client, { plan_id });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("queue wait timed out");
    expect((await call(client, { plan_id })).isError).toBeFalsy();
  });

  it("a sealed store (handed over) neither makes nor applies plans, and keeps them", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { client, plan_id, plans } = await planned(pb);
    plans.seal();
    const apply = await call(client, { plan_id });
    expect(apply.isError).toBe(true);
    expect(apply.text).toBe(HANDING_OVER_TEXT);
    const fresh = await call(client, { name: "rename_layers", params: {} });
    expect(fresh.isError).toBe(true);
    expect(fresh.text).toBe(HANDING_OVER_TEXT);
    expect(plans.export().map((p) => p.id)).toEqual([plan_id]);
    plans.unseal();
    expect((await call(client, { plan_id })).isError).toBeFalsy();
  });

  it("plans record the file name and connection they were made on", async () => {
    const pb = planningBridge([file("f1", "One")]);
    const { plans } = await planned(pb);
    const [p] = plans.export();
    expect(p.fileName).toBe("One");
    expect(p.connId).toBe(1);
  });
});
