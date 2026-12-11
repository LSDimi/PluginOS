import { describe, it, expect, beforeEach } from "vitest";
import { LAST_EDITED_BY_KEY } from "@pluginos/shared";
import { installMockFigma, type MockFigma } from "./helpers/mock-figma";
import { runExecute, type ExecuteRequest } from "../sandbox/execute";
import { createJournalStore, type JournalStore } from "../journal/store";

const session = { id: "s1", label: "Claude A" };

let m: MockFigma;
let store: JournalStore;
beforeEach(() => {
  m = installMockFigma();
  store = createJournalStore(m.figma);
});

function exec(run: ExecuteRequest["run"], extra: Partial<ExecuteRequest> = {}) {
  return runExecute(m.figma, { run, timeout: 1000, session, ...extra }, { store });
}

describe("execute_figma journal", () => {
  it("records x and fills set by the code, and returns journal_entry", async () => {
    const n = m.addNode("RECTANGLE", { x: 10 });
    const fillsBefore = JSON.parse(JSON.stringify(n.fills));
    const out: any = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.x = 50;
      node.fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 1 }, opacity: 1 }];
      return { ok: true };
    });

    expect(out.ok).toBe(true);
    expect(out.journal_entry).toBe("s1/1");
    expect(out._hint).toBeUndefined();
    const entry = store.get("s1/1")!;
    expect(entry.op).toBe("execute_figma");
    expect(entry.checkpoint).toBeNull();
    expect(entry.partial).toBe(false);
    expect(entry.nodes).toEqual([
      {
        id: n.id,
        before: { x: 10, fills: fillsBefore },
        after: { x: 50, fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 1 }, opacity: 1 }] },
      },
    ]);
    expect(JSON.parse(n.getPluginData(LAST_EDITED_BY_KEY))).toEqual({
      label: "Claude A",
      at: entry.at,
    });
  });

  it("notes a prop outside JOURNALED_PROPS in notJournaled and adds the hint", async () => {
    const n = m.addNode("RECTANGLE");
    const out: any = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.cornerRadius = 8;
      return null;
    });
    const entry = store.get(out.journal_entry)!;
    expect(entry.notJournaled).toEqual([`cornerRadius on ${n.id}`]);
    expect(out._hint).toMatch(/^Some changes are not journaled/);
    expect(n.cornerRadius).toBe(8);
  });

  it("uses the checkpoint name in the hint when a checkpoint was taken", async () => {
    const n = m.addNode("RECTANGLE");
    const out: any = await runExecute(
      m.figma,
      {
        run: async (figma) => {
          ((await figma.getNodeByIdAsync(n.id)) as any).cornerRadius = 4;
          return {};
        },
        timeout: 1000,
        session,
      },
      { store, checkpoint: "PluginOS · Claude A · execute_figma" }
    );
    expect(out._hint).toBe(
      "Some changes are not journaled — restore checkpoint PluginOS · Claude A · execute_figma to undo them."
    );
    expect(store.get(out.journal_entry)!.checkpoint).toBe("PluginOS · Claude A · execute_figma");
  });

  it("caps notJournaled at 20 items plus '… and N more'", async () => {
    const n = m.addNode("RECTANGLE");
    const out: any = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      for (let i = 0; i < 25; i++) node[`custom${i}`] = i;
      return {};
    });
    const nj = store.get(out.journal_entry)!.notJournaled;
    expect(nj).toHaveLength(21);
    expect(nj[0]).toBe(`custom0 on ${n.id}`);
    expect(nj[19]).toBe(`custom19 on ${n.id}`);
    expect(nj[20]).toBe("… and 5 more");
  });

  it("notes write methods the journal cannot record", async () => {
    const n = m.addNode("RECTANGLE");
    const out: any = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.setPluginData("k", "v");
      return {};
    });
    expect(store.get(out.journal_entry)!.notJournaled).toEqual([`setPluginData() on ${n.id}`]);
  });

  it("commits a partial entry when the code throws, and still returns the error", async () => {
    const n = m.addNode("RECTANGLE", { x: 1 });
    await expect(
      exec(async (figma) => {
        const node: any = await figma.getNodeByIdAsync(n.id);
        node.x = 99;
        throw new Error("boom");
      })
    ).rejects.toThrow("boom (journal_entry s1/1, partial)");
    const entry = store.get("s1/1")!;
    expect(entry.partial).toBe(true);
    expect(entry.nodes[0]).toEqual({ id: n.id, before: { x: 1 }, after: { x: 99 } });
  });

  it("a throw before any write returns the plain error and saves nothing", async () => {
    await expect(
      exec(async () => {
        throw new Error("nope");
      })
    ).rejects.toThrow(/^nope$/);
    expect(store.list()).toEqual([]);
  });

  it("puts figma.createFrame() in created (recorder and nodechange CREATE deduped)", async () => {
    const out: any = await exec(async (figma) => {
      const f = figma.createFrame();
      m.emitNodeChange(m.page, [
        { type: "CREATE", id: f.id, origin: "LOCAL", node: m.nodes.get(f.id) },
      ]);
      return f.id;
    });
    // A non-object result is wrapped so the journal fields have somewhere to go.
    expect(typeof out.result).toBe("string");
    const entry = store.get(out.journal_entry)!;
    expect(entry.created).toEqual([out.result]);
  });

  it("takes created and removed ids from nodechange events alone", async () => {
    const gone = m.addNode("RECTANGLE", { name: "Old" });
    const out: any = await exec(async () => {
      // Writes the sandbox cannot see (e.g. through a plugin API side effect).
      const made = m.addNode("ELLIPSE");
      m.emitNodeChange(m.page, [
        { type: "CREATE", id: made.id, origin: "LOCAL", node: made },
        { type: "DELETE", id: gone.id, origin: "LOCAL", node: { id: gone.id, removed: true } },
      ]);
      return {};
    });
    const entry = store.get(out.journal_entry)!;
    expect(entry.created).toHaveLength(1);
    expect(entry.removed).toEqual([{ id: gone.id, name: "", type: "UNKNOWN" }]);
  });

  it("dedupes a removal reported by both remove() and a DELETE event, keeping name/type", async () => {
    const n = m.addNode("RECTANGLE", { name: "Box" });
    const out: any = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.x = 5;
      node.remove();
      m.emitNodeChange(m.page, [
        { type: "DELETE", id: n.id, origin: "LOCAL", node: { id: n.id, removed: true } },
      ]);
      return {};
    });
    const entry = store.get(out.journal_entry)!;
    expect(entry.removed).toEqual([{ id: n.id, name: "Box", type: "RECTANGLE" }]);
  });

  it("keeps name/type captured earlier when a touched node is deleted via event only", async () => {
    const n = m.addNode("TEXT", { name: "Label" });
    const out: any = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.opacity = 0.5;
      m.emitNodeChange(m.page, [
        { type: "DELETE", id: n.id, origin: "LOCAL", node: { id: n.id, removed: true } },
      ]);
      return {};
    });
    expect(store.get(out.journal_entry)!.removed).toEqual([
      { id: n.id, name: "Label", type: "TEXT" },
    ]);
  });

  it("ignores REMOTE changes from collaborators", async () => {
    const other = m.addNode("RECTANGLE");
    const out: any = await exec(async () => {
      m.emitNodeChange(m.page, [{ type: "CREATE", id: other.id, origin: "REMOTE", node: other }]);
      return { read: true };
    });
    expect(out).toEqual({ read: true });
    expect(store.list()).toEqual([]);
  });

  it("listens on pages the code loads, and removes every listener after commit", async () => {
    const p2 = m.addPage("Page 2");
    const out: any = await exec(async (figma) => {
      const page: any = await figma.getNodeByIdAsync(p2.id);
      await page.loadAsync();
      expect(m.listenerCount(p2)).toBe(1);
      expect(m.listenerCount(m.page)).toBe(1);
      m.emitNodeChange(p2, [{ type: "CREATE", id: "9:9", origin: "LOCAL", node: { id: "9:9" } }]);
      return {};
    });
    expect(store.get(out.journal_entry)!.created).toEqual(["9:9"]);
    expect(m.listenerCount(p2)).toBe(0);
    expect(m.listenerCount(m.page)).toBe(0);
  });

  it("a read-only call creates no entry and registers no listener", async () => {
    const n = m.addNode("RECTANGLE");
    const before = store.list();
    const out: any = await exec(
      async (figma) => {
        expect(m.listenerCount(m.page)).toBe(0);
        const node: any = await figma.getNodeByIdAsync(n.id);
        return { name: node.name };
      },
      { readOnly: true }
    );
    expect(out).toEqual({ name: n.name });
    expect(store.list()).toEqual(before);
  });

  it("a write-capable call that only reads returns the raw result and saves nothing", async () => {
    const out = await exec(async () => 42);
    expect(out).toBe(42);
    expect(store.list()).toEqual([]);
  });

  it("returns journal_error when saving the entry fails, without failing the call", async () => {
    const n = m.addNode("RECTANGLE");
    m.root.setPluginData = () => {
      throw new Error("view-only file");
    };
    const out: any = await exec(async (figma) => {
      ((await figma.getNodeByIdAsync(n.id)) as any).x = 3;
      return { done: true };
    });
    expect(out.done).toBe(true);
    expect(out.journal_entry).toBeUndefined();
    expect(out.journal_error).toBe("view-only file");
  });
});
