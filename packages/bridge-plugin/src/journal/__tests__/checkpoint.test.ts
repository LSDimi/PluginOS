import { describe, it, expect, beforeEach } from "vitest";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import { addNoCheckpointNote, ensureCheckpoint } from "../checkpoint";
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
