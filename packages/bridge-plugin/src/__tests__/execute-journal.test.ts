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
    const out = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.x = 50;
      node.fills = [{ type: "SOLID", color: { r: 0, g: 0, b: 1 }, opacity: 1 }];
      return { ok: true };
    });

    // Ruling 17: the user's value is untouched; journal fields travel beside it.
    expect(out.value).toEqual({ ok: true });
    expect(out.meta).toEqual({ journal_entry: "s1/1" });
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
    const out = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.clipsContent = true;
      return null;
    });
    expect(out.value).toBeNull();
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.notJournaled).toEqual([`clipsContent on ${n.id}`]);
    expect(out.meta._hint).toMatch(/^Some changes are not journaled/);
    expect(n.clipsContent).toBe(true);
  });

  it("does not note appendChild/insertChild when parent and child were both created in the entry", async () => {
    const out = await exec(async (figma) => {
      const parent: any = figma.createFrame();
      const a: any = figma.createFrame();
      const b: any = figma.createFrame();
      parent.appendChild(a);
      parent.insertChild(0, b);
      return null;
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.notJournaled).toEqual([]);
    expect(out.meta._hint).toBeUndefined();
  });

  it("still notes appendChild/insertChild when an existing node moves into a created frame", async () => {
    const existing = m.addNode("RECTANGLE");
    const out = await exec(async (figma) => {
      const parent: any = figma.createFrame();
      const node: any = await figma.getNodeByIdAsync(existing.id);
      parent.appendChild(node);
      return parent.id;
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.notJournaled).toEqual([`appendChild() on ${out.value}`]);
  });

  it("uses the checkpoint name in the hint when a checkpoint was taken", async () => {
    const n = m.addNode("RECTANGLE");
    const out = await runExecute(
      m.figma,
      {
        run: async (figma) => {
          ((await figma.getNodeByIdAsync(n.id)) as any).clipsContent = true;
          return {};
        },
        timeout: 1000,
        session,
      },
      { store, checkpoint: "PluginOS · Claude A · execute_figma" }
    );
    expect(out.meta._hint).toBe(
      "Some changes are not journaled — restore checkpoint PluginOS · Claude A · execute_figma to undo them."
    );
    expect(store.get(out.meta.journal_entry as string)!.checkpoint).toBe(
      "PluginOS · Claude A · execute_figma"
    );
  });

  it("caps notJournaled at 20 items plus '… and N more'", async () => {
    const n = m.addNode("RECTANGLE");
    const out = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      for (let i = 0; i < 25; i++) node[`custom${i}`] = i;
      return {};
    });
    const nj = store.get(out.meta.journal_entry as string)!.notJournaled;
    expect(nj).toHaveLength(21);
    expect(nj[0]).toBe(`custom0 on ${n.id}`);
    expect(nj[19]).toBe(`custom19 on ${n.id}`);
    expect(nj[20]).toBe("… and 5 more");
  });

  it("notes write methods the journal cannot record", async () => {
    const n = m.addNode("RECTANGLE");
    const out = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.setPluginData("k", "v");
      return {};
    });
    expect(store.get(out.meta.journal_entry as string)!.notJournaled).toEqual([
      `setPluginData() on ${n.id}`,
    ]);
  });

  it("commits a partial entry when the code throws, and still returns the error", async () => {
    const n = m.addNode("RECTANGLE", { x: 1 });
    await expect(
      exec(async (figma) => {
        const node: any = await figma.getNodeByIdAsync(n.id);
        node.x = 99;
        throw new Error("boom");
      })
    ).rejects.toThrow(/^boom \(journal_entry s1\/1, partial\)$/);
    const entry = store.get("s1/1")!;
    expect(entry.partial).toBe(true);
    expect(entry.nodes[0]).toEqual({ id: n.id, before: { x: 1 }, after: { x: 99 } });
    expect(m.listenerCount(m.page)).toBe(0);
  });

  it("appends the not-journaled hint to the error of a partial entry", async () => {
    const n = m.addNode("RECTANGLE");
    await expect(
      exec(async (figma) => {
        const node: any = await figma.getNodeByIdAsync(n.id);
        node.clipsContent = true;
        throw new Error("boom");
      })
    ).rejects.toThrow(
      "boom (journal_entry s1/1, partial) Some changes are not journaled — no checkpoint was taken, so revert cannot undo them."
    );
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
    const out = await exec(async (figma) => {
      const f = figma.createFrame();
      m.emitNodeChange(m.page, [
        { type: "CREATE", id: f.id, origin: "LOCAL", node: m.nodes.get(f.id) },
      ]);
      return f.id;
    });
    // Ruling 17: a non-object result stays as it is.
    expect(typeof out.value).toBe("string");
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.created).toEqual([out.value]);
  });

  it("stamps lastEditedBy on created nodes that still exist, with no props set", async () => {
    const out = await exec(async (figma) => {
      const f = figma.createFrame();
      const g = figma.createFrame();
      // Created through nodechange only (no proxy call).
      const h = m.addNode("RECTANGLE");
      m.emitNodeChange(m.page, [{ type: "CREATE", id: h.id, origin: "LOCAL", node: h }]);
      void g;
      return [f.id, h.id];
    });
    const [fId, hId] = out.value as string[];
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.created).toEqual(expect.arrayContaining([fId, hId]));
    for (const id of [fId, hId]) {
      expect(JSON.parse(m.nodes.get(id)!.getPluginData(LAST_EDITED_BY_KEY))).toEqual({
        label: "Claude A",
        at: entry.at,
      });
    }
  });

  it("leaves a result with its own journal_entry key untouched", async () => {
    const n = m.addNode("RECTANGLE");
    const out = await exec(async (figma) => {
      ((await figma.getNodeByIdAsync(n.id)) as any).x = 7;
      return { journal_entry: "mine", _hint: "mine too" };
    });
    expect(out.value).toEqual({ journal_entry: "mine", _hint: "mine too" });
    expect(out.meta).toEqual({ journal_entry: "s1/1" });
  });

  it("nets out a frame created and removed through the proxy (Ruling 18)", async () => {
    const keep = m.addNode("RECTANGLE", { x: 0 });
    const out = await exec(async (figma) => {
      const f = figma.createFrame();
      f.remove();
      ((await figma.getNodeByIdAsync(keep.id)) as any).x = 1;
      return {};
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.created).toEqual([]);
    expect(entry.removed).toEqual([]);
  });

  it("drops a netted id from nodes too, so revert never reports it (Ruling 18)", async () => {
    const keep = m.addNode("RECTANGLE", { x: 0 });
    const out = await exec(async (figma) => {
      const f: any = figma.createFrame();
      f.name = "temp";
      f.remove();
      ((await figma.getNodeByIdAsync(keep.id)) as any).x = 1;
      return {};
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.created).toEqual([]);
    expect(entry.nodes.map((n) => n.id)).toEqual([keep.id]);
  });

  it("records a created node's descendants at creation time (Ruling 24)", async () => {
    const source = m.addNode("FRAME", { name: "Src" });
    const out = await exec(async (figma) => {
      const f: any = figma.createFrame();
      // A copy with a child, made through the API.
      const kid = m.addNode("RECTANGLE");
      kid.parent = m.nodes.get(f.id)!;
      m.nodes.get(f.id)!.children = [kid];
      void source;
      return {};
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    // The frame was empty when created: the child added later is not recorded.
    expect(entry.createdSubtree ?? []).toEqual([]);
  });

  it("nets out a node created and removed per CREATE + DELETE events (Ruling 18)", async () => {
    const keep = m.addNode("RECTANGLE", { x: 0 });
    const out = await exec(async (figma) => {
      m.emitNodeChange(m.page, [
        { type: "CREATE", id: "7:7", origin: "LOCAL", node: { id: "7:7" } },
        { type: "DELETE", id: "7:7", origin: "LOCAL", node: { id: "7:7", removed: true } },
      ]);
      ((await figma.getNodeByIdAsync(keep.id)) as any).x = 1;
      return {};
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.created).toEqual([]);
    expect(entry.removed).toEqual([]);
  });

  it("an untouched scene node removed via the proxy keeps name/type though reads throw after remove", async () => {
    m = installMockFigma({ strictRemoved: true });
    store = createJournalStore(m.figma);
    const n = m.addNode("ELLIPSE", { name: "Dot" });
    const out = await exec(async (figma) => {
      ((await figma.getNodeByIdAsync(n.id)) as any).remove();
      return {};
    });
    expect(() => n.name).toThrow();
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.removed).toEqual([{ id: n.id, name: "Dot", type: "ELLIPSE" }]);
  });

  it("a page removed via the proxy is notJournaled 'page removal', not in removed", async () => {
    m = installMockFigma({ strictRemoved: true });
    store = createJournalStore(m.figma);
    const p2 = m.addPage("Old page");
    const out = await exec(async (figma) => {
      ((await figma.getNodeByIdAsync(p2.id)) as any).remove();
      return {};
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.removed).toEqual([]);
    expect(entry.notJournaled).toEqual(["page removal"]);
  });

  it("a Variable prop set is noted as '<prop> on VariableID:…'", async () => {
    const v = m.addVariable("brand/primary");
    const out = await exec(async (figma) => {
      const variable: any = await figma.variables.getVariableByIdAsync(v.id);
      variable.name = "brand/main";
      return {};
    });
    expect(v.name).toBe("brand/main");
    expect(store.get(out.meta.journal_entry as string)!.notJournaled).toEqual([`name on ${v.id}`]);
  });

  it("takes created and removed ids from nodechange events alone", async () => {
    const gone = m.addNode("RECTANGLE", { name: "Old" });
    const out = await exec(async () => {
      // Writes the sandbox cannot see (e.g. through a plugin API side effect).
      const made = m.addNode("ELLIPSE");
      m.emitNodeChange(m.page, [
        { type: "CREATE", id: made.id, origin: "LOCAL", node: made },
        { type: "DELETE", id: gone.id, origin: "LOCAL", node: { id: gone.id, removed: true } },
      ]);
      return {};
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.created).toHaveLength(1);
    expect(entry.removed).toEqual([{ id: gone.id, name: "", type: "UNKNOWN" }]);
  });

  it("dedupes a removal reported by both remove() and a DELETE event, keeping name/type", async () => {
    const n = m.addNode("RECTANGLE", { name: "Box" });
    const out = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.x = 5;
      node.remove();
      m.emitNodeChange(m.page, [
        { type: "DELETE", id: n.id, origin: "LOCAL", node: { id: n.id, removed: true } },
      ]);
      return {};
    });
    const entry = store.get(out.meta.journal_entry as string)!;
    expect(entry.removed).toEqual([{ id: n.id, name: "Box", type: "RECTANGLE" }]);
  });

  it("keeps name/type captured earlier when a touched node is deleted via event only", async () => {
    const n = m.addNode("TEXT", { name: "Label" });
    const out = await exec(async (figma) => {
      const node: any = await figma.getNodeByIdAsync(n.id);
      node.opacity = 0.5;
      m.emitNodeChange(m.page, [
        { type: "DELETE", id: n.id, origin: "LOCAL", node: { id: n.id, removed: true } },
      ]);
      return {};
    });
    expect(store.get(out.meta.journal_entry as string)!.removed).toEqual([
      { id: n.id, name: "Label", type: "TEXT" },
    ]);
  });

  it("ignores REMOTE changes from collaborators", async () => {
    const other = m.addNode("RECTANGLE");
    const out = await exec(async () => {
      m.emitNodeChange(m.page, [{ type: "CREATE", id: other.id, origin: "REMOTE", node: other }]);
      return { read: true };
    });
    expect(out).toEqual({ value: { read: true }, meta: {} });
    expect(store.list()).toEqual([]);
  });

  it("listens on pages the code loads, and removes every listener after commit", async () => {
    const p2 = m.addPage("Page 2");
    const out = await exec(async (figma) => {
      const page: any = await figma.getNodeByIdAsync(p2.id);
      await page.loadAsync();
      expect(m.listenerCount(p2)).toBe(1);
      expect(m.listenerCount(m.page)).toBe(1);
      m.emitNodeChange(p2, [{ type: "CREATE", id: "9:9", origin: "LOCAL", node: { id: "9:9" } }]);
      return {};
    });
    expect(store.get(out.meta.journal_entry as string)!.created).toEqual(["9:9"]);
    expect(m.listenerCount(p2)).toBe(0);
    expect(m.listenerCount(m.page)).toBe(0);
  });

  it("a read-only call creates no entry and registers no listener", async () => {
    const n = m.addNode("RECTANGLE");
    const before = store.list();
    const out = await exec(
      async (figma) => {
        expect(m.listenerCount(m.page)).toBe(0);
        const node: any = await figma.getNodeByIdAsync(n.id);
        return { name: node.name };
      },
      { readOnly: true }
    );
    expect(out).toEqual({ value: { name: n.name }, meta: {} });
    expect(store.list()).toEqual(before);
  });

  it("a write-capable call that only reads returns the raw result and saves nothing", async () => {
    const out = await exec(async () => 42);
    expect(out).toEqual({ value: 42, meta: {} });
    expect(store.list()).toEqual([]);
  });

  it("returns journal_error when saving the entry fails, without failing the call", async () => {
    const n = m.addNode("RECTANGLE");
    m.root.setPluginData = () => {
      throw new Error("view-only file");
    };
    const out = await exec(async (figma) => {
      ((await figma.getNodeByIdAsync(n.id)) as any).x = 3;
      return { done: true };
    });
    expect(out.value).toEqual({ done: true });
    expect(out.meta).toEqual({ journal_error: "view-only file" });
  });

  describe("timeout text", () => {
    const hang = () => new Promise<never>(() => {});

    it("says the script may still be running and names the checkpoint", async () => {
      const err = await runExecute(
        m.figma,
        { run: hang, timeout: 20, session },
        { store, checkpoint: "PluginOS checkpoint 1" }
      ).catch((e: Error) => e);
      expect((err as Error).message).toContain(
        "Execution timed out after 20 ms. The script may still be running; changes it makes from now on are not journaled. Check the file, or restore checkpoint PluginOS checkpoint 1 if one was saved."
      );
    });

    it("without a checkpoint it still says so", async () => {
      const err = await runExecute(m.figma, { run: hang, timeout: 20, session }, { store }).catch(
        (e: Error) => e
      );
      expect((err as Error).message).toMatch(
        /^Execution timed out after 20 ms\. The script may still be running; changes it makes from now on are not journaled\. Check the file\./
      );
    });

    it("a readOnly timeout carries the same text", async () => {
      const err = await runExecute(
        m.figma,
        { run: hang, timeout: 20, session, readOnly: true },
        { store }
      ).catch((e: Error) => e);
      const msg = (err as Error).message;
      expect(msg).toContain("The script may still be running");
      expect(msg).not.toContain("not journaled");
    });
  });
});
