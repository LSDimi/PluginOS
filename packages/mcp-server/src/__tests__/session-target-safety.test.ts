import { describe, it, expect, vi } from "vitest";
import type { FileInfo, IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../server.js";
import { SessionRegistry, type Session } from "../sessions/session-registry.js";

// Two sessions ("Claude" and "Steve") on one bridge, separate files: a
// session must never be steered toward, or write to, the other's file.

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

function file(fileId: string, fileName: string, lastUserActivityAt = 1): FileInfo {
  return {
    fileId,
    fileName,
    currentPage: "Page 1",
    editorType: "figma",
    background: false,
    stale: false,
    lastUserActivityAt,
    targetedBy: [],
  };
}

const MINE = file("id-mine", "Claude's file", 100);
const THEIRS = file("id-theirs", "Steve's file", 200);

/** A bridge whose connected files (and their connection ids) tests can change. */
function bridgeWith(initial: FileInfo[]) {
  let files = initial;
  const conns = new Map<string, number>(initial.map((f, i) => [f.fileId, i + 1]));
  const bridge: IPluginBridge = {
    sendAndWait: vi.fn<IPluginBridge["sendAndWait"]>().mockResolvedValue({
      id: "t",
      type: "result",
      success: true,
      result: { ok: true },
    }),
    getStatus: vi.fn<IPluginBridge["getStatus"]>((fileId?: string | null) => {
      const pick =
        fileId === undefined
          ? [...files].sort((a, b) => b.lastUserActivityAt - a.lastUserActivityAt)[0]
          : files.find((f) => f.fileId === fileId);
      return {
        connected: files.length > 0,
        fileId: pick?.fileId ?? null,
        fileName: pick?.fileName ?? null,
        currentPage: pick?.currentPage ?? null,
        port: 9900,
        connectedFiles: files.length,
        rest: pick ? "not_configured" : null,
      };
    }),
    listFiles: vi.fn(() => files),
    isConnected: vi.fn((id?: string) =>
      id ? files.some((f) => f.fileId === id) : files.length > 0
    ),
    connectionId: (id: string) => (files.some((f) => f.fileId === id) ? conns.get(id)! : null),
  };
  return {
    bridge,
    setFiles(next: FileInfo[]) {
      files = next;
    },
    /** A new plugin socket for `id` (reload, reconnect, or a duplicate taking it). */
    reconnect(id: string) {
      conns.set(id, (conns.get(id) ?? 0) + 100);
    },
  };
}

async function connect(
  bridge: IPluginBridge,
  registry: SessionRegistry,
  label: string,
  targetWaitMs = 300
): Promise<{ client: Client; session: Session }> {
  const session = registry.create(label);
  const server = createPluginOSServer(bridge, session, registry, { targetWaitMs });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: label, version: "1.0.0" });
  await client.connect(ct);
  return { client, session };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

function json(r: ToolResult): Record<string, unknown> {
  return JSON.parse(r.content[0].text) as Record<string, unknown>;
}

describe("I1: a reconnecting target is waited for, never swapped", () => {
  it("a write waits for the sticky target to reconnect and lands there", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude", 2000);
    await call(client, "list_files", { use: "id-mine" });

    b.setFiles([THEIRS]); // promotion/handover: Claude's plugin is reconnecting
    setTimeout(() => b.setFiles([MINE, THEIRS]), 400);
    const r = await call(client, "execute_figma", { code: "return 1" });
    expect(r.isError).toBeFalsy();
    expect(vi.mocked(b.bridge.sendAndWait).mock.lastCall![2]).toBe("id-mine");
  });

  it("the error after waiting says reconnecting and never offers another session's file", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });

    b.setFiles([THEIRS]);
    const r = await call(client, "execute_figma", { code: "return 1" });
    expect(r.isError).toBe(true);
    const text = r.content[0].text;
    expect(text).toContain("Claude's file");
    expect(text).toContain("not connected right now");
    expect(text).toContain("wait_for_reconnect");
    expect(text).toContain("Don't switch files unless the user asks");
    expect(text).not.toContain("Steve's file");
    expect(text).not.toContain("id-theirs");
    expect(b.bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("wait_for_reconnect waits for this session's target, not any file", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });
    b.setFiles([THEIRS]);
    setTimeout(() => b.setFiles([THEIRS, MINE]), 700);

    const r = json(await call(client, "wait_for_reconnect", { timeoutSec: 5 }));
    expect(r.connected).toBe(true);
    expect(r.waitedMs as number).toBeGreaterThanOrEqual(500);
    expect(r.fileId).toBe("id-mine");
    expect(r.fileName).toBe("Claude's file");
    expect(r).not.toHaveProperty("fileKey");
  });

  it("get_status reports this session's target and never shows another session's file as its own", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });

    let s = json(await call(client, "get_status"));
    expect(s.target).toEqual({ fileId: "id-mine", fileName: "Claude's file", connected: true });
    expect(s.fileId).toBe("id-mine");
    expect(s.fileName).toBe("Claude's file");

    b.setFiles([THEIRS]); // Claude's file is reconnecting; Steve's is the most recent
    s = json(await call(client, "get_status"));
    expect(s.connected).toBe(true); // bridge-wide
    expect(s.target).toEqual({ fileId: "id-mine", fileName: "Claude's file", connected: false });
    expect(s.fileId).toBeNull();
    expect(s.fileName).toBeNull();
    expect(JSON.stringify(s)).not.toContain("Steve's file");
    expect(s).not.toHaveProperty("fileKey");
  });

  it("get_status without a target shows only a file no other session targets", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client } = await connect(b.bridge, registry, "Claude");

    const s = json(await call(client, "get_status"));
    expect(s.target).toBeNull();
    expect(s.fileId).toBe("id-mine"); // Steve's is more recent but is Steve's
  });
});

describe("I2: lone-file auto-bind never binds a write to another session's file", () => {
  it("write: the only open file is another session's target → not sent, not sticky", async () => {
    const b = bridgeWith([THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client, session } = await connect(b.bridge, registry, "Claude");

    const r = await call(client, "execute_figma", { code: "return 1" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Steve");
    expect(r.content[0].text).toMatch(/not sent/);
    expect(session.targetFileId).toBeNull();
    expect(b.bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("read: goes to the lone file with a note but does not become sticky", async () => {
    const b = bridgeWith([THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client, session } = await connect(b.bridge, registry, "Claude");

    const r = await call(client, "run_operation", { name: "get_selection" });
    expect(r.isError).toBeFalsy();
    expect(json(r)._target_note).toContain("Steve");
    expect(session.targetFileId).toBeNull();
  });

  it("a lone file nobody targets still auto-binds (spec 6.3 step 3)", async () => {
    const b = bridgeWith([MINE]);
    const registry = new SessionRegistry();
    const { client, session } = await connect(b.bridge, registry, "Claude");
    const r = await call(client, "execute_figma", { code: "return 1" });
    expect(r.isError).toBeFalsy();
    expect(session.targetFileId).toBe("id-mine");
  });

  it("naming the other session's file explicitly is allowed (the user chose it)", async () => {
    const b = bridgeWith([THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client } = await connect(b.bridge, registry, "Claude");
    const r = await call(client, "execute_figma", { code: "return 1", file: "Steve's file" });
    expect(r.isError).toBeFalsy();
  });
});

describe("I5: a duplicate that inherits the target's id is not written to", () => {
  it("new connection + different name → write refused naming both", async () => {
    const b = bridgeWith([MINE]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });

    // The original closes; its duplicate ("... (Copy)") connects with the same id.
    b.reconnect("id-mine");
    b.setFiles([file("id-mine", "Claude's file (Copy)")]);
    const r = await call(client, "execute_figma", { code: "return 1" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Claude's file");
    expect(r.content[0].text).toContain("Claude's file (Copy)");
    expect(b.bridge.sendAndWait).not.toHaveBeenCalled();

    // Re-choosing it explicitly confirms the new identity.
    await call(client, "list_files", { use: "id-mine" });
    expect((await call(client, "execute_figma", { code: "return 1" })).isError).toBeFalsy();
  });

  it("new connection + same name (plugin reload) → write goes through", async () => {
    const b = bridgeWith([MINE]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });
    b.reconnect("id-mine");
    expect((await call(client, "execute_figma", { code: "return 1" })).isError).toBeFalsy();
  });

  it("same connection + new name (renamed in place) → write goes through, name re-recorded", async () => {
    const b = bridgeWith([MINE]);
    const registry = new SessionRegistry();
    const { client, session } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });
    b.setFiles([file("id-mine", "Renamed")]);
    expect((await call(client, "execute_figma", { code: "return 1" })).isError).toBeFalsy();
    expect(session.targetFileName).toBe("Renamed");
  });

  it("a target restored with its name (after a daemon restart) is checked too", async () => {
    const b = bridgeWith([file("id-mine", "Other name")]);
    const registry = new SessionRegistry();
    const { client, session } = await connect(b.bridge, registry, "Claude");
    session.targetFileId = "id-mine";
    session.targetFileName = "Claude's file";
    session.targetConnId = null;
    const r = await call(client, "execute_figma", { code: "return 1" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Other name");
  });
});
