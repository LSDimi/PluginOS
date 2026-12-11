import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { CHECKPOINT_WAIT_MS } from "@pluginos/shared";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import { addNoCheckpointNote, ensureCheckpoint } from "../checkpoint";
import { handleExecuteMessage } from "../../handle-execute";
import { dispatchRunOperation } from "../../dispatch";
import { beginEntry, runWithJournal } from "../journal";
import { createJournalStore } from "../store";
import { getOperation } from "../../operations/registry";
import "../../operations";

const steve = { id: "s1", label: "Claude (Steve)" };
const other = { id: "s2", label: "Claude (Ann)" };
const on = { enabled: true, force: false };

let m: MockFigma;
beforeEach(() => {
  m = installMockFigma();
});

describe("ensureCheckpoint", () => {
  it("first write saves a version titled with session and op", async () => {
    const t = await ensureCheckpoint(steve, "set_fills", on);
    expect(t).toBe("PluginOS · Claude (Steve) · set_fills");
    expect(m.checkpoints.map((c) => c.title)).toEqual([t]);
    expect(m.rootData.get("pluginos/checkpointed/s1")).toBe(t);
  });

  it("second write in the same session does not save again but returns the title", async () => {
    const t = await ensureCheckpoint(steve, "set_fills", on);
    expect(await ensureCheckpoint(steve, "rename", on)).toBe(t);
    expect(m.checkpoints).toHaveLength(1);
  });

  it("a different session saves its own", async () => {
    await ensureCheckpoint(steve, "set_fills", on);
    await ensureCheckpoint(other, "set_fills", on);
    expect(m.checkpoints).toHaveLength(2);
  });

  it("force saves again", async () => {
    await ensureCheckpoint(steve, "set_fills", on);
    const t = await ensureCheckpoint(steve, "bulk", { enabled: true, force: true });
    expect(t).toBe("PluginOS · Claude (Steve) · bulk");
    expect(m.checkpoints).toHaveLength(2);
  });

  it("enabled:false never saves and returns null", async () => {
    expect(await ensureCheckpoint(steve, "set_fills", { enabled: false, force: true })).toBeNull();
    expect(m.checkpoints).toHaveLength(0);
  });

  it("concurrent first writes share one save", async () => {
    const [a, b] = await Promise.all([
      ensureCheckpoint(steve, "set_fills", on),
      ensureCheckpoint(steve, "rename", on),
    ]);
    expect(a).toBe(b);
    expect(m.checkpoints).toHaveLength(1);
  });

  it("a rejecting save returns null, records nothing, and the write still runs", async () => {
    m = installMockFigma({ saveVersionHistory: "reject" });
    expect(await ensureCheckpoint(steve, "set_fills", on)).toBeNull();
    expect(m.rootData.has("pluginos/checkpointed/s1")).toBe(false);

    const writer = beginEntry(steve, "set_fills", null);
    const node = m.addNode("RECTANGLE", { x: 1 });
    let ran = false;
    const run = await runWithJournal(writer, createJournalStore(m.figma), async () => {
      writer.before(node, "x");
      node.x = 9;
      ran = true;
      return { ok: true };
    });
    expect(ran).toBe(true);
    expect(run.entry!.checkpoint).toBeNull();
  });

  it("the no-checkpoint note appends to an existing _note", () => {
    expect(addNoCheckpointNote(undefined)).toMatch(/no checkpoint/);
    expect(addNoCheckpointNote("background tab.")).toMatch(/^background tab\. .*no checkpoint/);
  });
});

describe("checkpoint wait bound (Ruling 30)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is 8000 ms", () => {
    expect(CHECKPOINT_WAIT_MS).toBe(8000);
  });

  it("a slow save gives up after CHECKPOINT_WAIT_MS; the save still records its title later", async () => {
    vi.useFakeTimers();
    m = installMockFigma({ saveVersionHistoryDelayMs: 20_000 });
    let settled: string | null | undefined;
    const p = ensureCheckpoint(steve, "set_fills", { ...on, waitMs: CHECKPOINT_WAIT_MS }).then(
      (t) => (settled = t)
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_WAIT_MS - 1);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(m.rootData.get("pluginos/checkpointed/s1")).toBe(
      "PluginOS · Claude (Steve) · set_fills"
    );
  });

  it("execute_figma write proceeds with the no-checkpoint note within the budget", async () => {
    vi.useFakeTimers();
    m = installMockFigma({ saveVersionHistoryDelayMs: 60_000 });
    const n = m.addNode("RECTANGLE", { x: 1 });
    const p = handleExecuteMessage(
      {
        id: "e1",
        type: "execute",
        code: `(await figma.getNodeByIdAsync(${JSON.stringify(n.id)})).x = 5; return 1;`,
        timeout: 2000,
        session: steve,
      },
      m.figma
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_WAIT_MS);
    const out = await p;
    expect(out.success).toBe(true);
    expect(n.x).toBe(5);
    expect(out.meta?._note).toMatch(/no checkpoint/);
    await vi.advanceTimersByTimeAsync(60_000); // let the slow save settle
  });

  it("a write run_operation proceeds with the no-checkpoint note within the budget", async () => {
    vi.useFakeTimers();
    m = installMockFigma({ saveVersionHistoryDelayMs: 60_000 });
    const n = m.addNode("RECTANGLE", { x: 1 });
    const p = dispatchRunOperation(
      {
        operation: "move_node",
        params: { node_ids: [n.id], x: 7 },
        session: steve,
      },
      { isHidden: () => false }
    );
    await vi.advanceTimersByTimeAsync(CHECKPOINT_WAIT_MS);
    const out: any = await p;
    expect(out.success).toBe(true);
    expect(n.x).toBe(7);
    expect(out.result._note).toMatch(/no checkpoint/);
    await vi.advanceTimersByTimeAsync(60_000); // let the slow save settle
  });
});

describe("checkpoint op", () => {
  it("saves on demand even after an automatic one, and returns the title", async () => {
    await ensureCheckpoint(steve, "set_fills", on);
    const handler = getOperation("checkpoint")!;
    expect(handler.manifest).toMatchObject({ kind: "write", journaled: false, touches: [] });
    const out: any = await handler.execute({ session: steve } as any);
    expect(out).toEqual({ checkpoint: "PluginOS · Claude (Steve) · checkpoint" });
    expect(m.checkpoints).toHaveLength(2);
  });

  it("reports failure instead of a title", async () => {
    m = installMockFigma({ saveVersionHistory: "reject" });
    const out: any = await getOperation("checkpoint")!.execute({ session: steve } as any);
    expect(out.checkpoint).toBeNull();
  });
});
