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
    features: ["safe-writes"],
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

    const r = await call(client, "run_operation", { name: "lint_styles" });
    expect(r.isError).toBeFalsy();
    expect(json(r)._target_note).toContain("Steve");
    expect(session.targetFileId).toBeNull();
  });

  it("execute_figma with readOnly: true targets as a read and sends readOnly", async () => {
    const b = bridgeWith([THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client, session } = await connect(b.bridge, registry, "Claude");

    const r = await call(client, "execute_figma", { code: "return 1", readOnly: true });
    expect(r.isError).toBeFalsy();
    expect(session.targetFileId).toBeNull();
    const send = b.bridge.sendAndWait as ReturnType<typeof vi.fn>;
    const [msg, , fileId] = send.mock.calls[0];
    expect(msg.readOnly).toBe(true);
    expect(fileId).toBe("id-theirs");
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

describe("explicit `file` naming this session's own target", () => {
  it("waits for it while it reconnects, like the sticky path", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude", 2000);
    await call(client, "list_files", { use: "id-mine" });
    b.setFiles([THEIRS]);
    setTimeout(() => b.setFiles([MINE, THEIRS]), 400);
    for (const file of ["id-mine", "claude's file"]) {
      if (file === "claude's file") {
        b.setFiles([THEIRS]);
        setTimeout(() => b.setFiles([MINE, THEIRS]), 400);
      }
      const r = await call(client, "execute_figma", { code: "return 1", file });
      expect(r.isError).toBeFalsy();
      expect(vi.mocked(b.bridge.sendAndWait).mock.lastCall![2]).toBe("id-mine");
    }
  });

  it("after the wait, the error never offers another session's file", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });
    b.setFiles([THEIRS]);
    const r = await call(client, "execute_figma", { code: "return 1", file: "Claude's file" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("not connected right now");
    expect(r.content[0].text).not.toContain("Steve's file");
    expect(r.content[0].text).not.toContain("id-theirs");
  });

  it("an unknown `file` lists only files no other session targets", async () => {
    const free = file("id-free", "Free file", 50);
    const b = bridgeWith([MINE, THEIRS, free]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client } = await connect(b.bridge, registry, "Claude");
    const r = await call(client, "execute_figma", { code: "return 1", file: "nope" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Free file");
    expect(r.content[0].text).toContain("Claude's file");
    expect(r.content[0].text).not.toContain("Steve's file");
  });
});

describe("mutating run_operation follows write rules", () => {
  it("set_text without `file` on another session's lone file is refused", async () => {
    const b = bridgeWith([THEIRS]);
    const registry = new SessionRegistry();
    const steve = await connect(b.bridge, registry, "Steve");
    await call(steve.client, "list_files", { use: "id-theirs" });
    const { client, session } = await connect(b.bridge, registry, "Claude");
    const r = await call(client, "run_operation", {
      name: "set_text",
      params: { node_id: "1:2", text: "hi" },
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Steve");
    expect(session.targetFileId).toBeNull();
    expect(b.bridge.sendAndWait).not.toHaveBeenCalled();
  });

  it("several files, no target: a mutating op is refused, a read-only op uses the most recent file", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude");
    const w = await call(client, "run_operation", { name: "delete_node", params: {} });
    expect(w.isError).toBe(true);
    expect(b.bridge.sendAndWait).not.toHaveBeenCalled();
    const r = await call(client, "run_operation", { name: "lint_styles", params: {} });
    expect(r.isError).toBeFalsy();
  });

  it("remove_hidden is a read in dry-run mode and a write with dry_run: false", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude");
    expect((await call(client, "run_operation", { name: "remove_hidden" })).isError).toBeFalsy();
    const w = await call(client, "run_operation", {
      name: "remove_hidden",
      params: { dry_run: false },
    });
    expect(w.isError).toBe(true);
  });

  it("an unknown op is treated as a write", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude");
    expect((await call(client, "run_operation", { name: "custom_thing" })).isError).toBe(true);
  });

  it("I5 duplicate: a mutating op is refused", async () => {
    const b = bridgeWith([MINE]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude");
    await call(client, "list_files", { use: "id-mine" });
    b.reconnect("id-mine");
    b.setFiles([file("id-mine", "Claude's file (Copy)")]);
    const r = await call(client, "run_operation", { name: "set_fills", params: {} });
    expect(r.isError).toBe(true);
    expect(b.bridge.sendAndWait).not.toHaveBeenCalled();
  });
});

describe("cancellation", () => {
  it("a write cancelled while waiting for its target is never sent", async () => {
    const b = bridgeWith([MINE, THEIRS]);
    const registry = new SessionRegistry();
    const { client } = await connect(b.bridge, registry, "Claude", 2000);
    await call(client, "list_files", { use: "id-mine" });
    b.setFiles([THEIRS]);
    const ac = new AbortController();
    const pending = client
      .callTool({ name: "execute_figma", arguments: { code: "return 1" } }, undefined, {
        signal: ac.signal,
      })
      .catch((e: Error) => e);
    setTimeout(() => ac.abort(), 150);
    setTimeout(() => b.setFiles([MINE, THEIRS]), 400);
    await pending;
    await new Promise((r) => setTimeout(r, 900));
    expect(b.bridge.sendAndWait).not.toHaveBeenCalled();
  });
});
