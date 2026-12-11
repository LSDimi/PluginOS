import { describe, it, expect, beforeEach } from "vitest";
import { LAST_EDITED_BY_KEY } from "@pluginos/shared";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import { getOperation } from "../../operations/index";
import { createOperationContextAsync } from "../../operations/context";
import { beginEntry, runWithJournal, shouldJournal } from "../journal";
import { createJournalStore } from "../store";

const session = { id: "s1", label: "Claude A" };

let m: MockFigma;
beforeEach(() => {
  m = installMockFigma();
});

async function run(op: string, params: Record<string, unknown>) {
  const handler = getOperation(op)!;
  const writer = beginEntry(session, op, null);
  const ctx = await createOperationContextAsync(params, handler.manifest.defaultScope ?? "page", {
    opName: op,
    session,
    journal: writer,
  });
  const store = createJournalStore(m.figma);
  const out = await runWithJournal(writer, store, () => handler.execute(ctx));
  return { ...out, store };
}

describe("journal: built-in write ops", () => {
  it("set_fills on 2 nodes records before/after fills and stamps lastEditedBy", async () => {
    const a = m.addNode("RECTANGLE", {
      fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 }, opacity: 1 }],
    });
    const b = m.addNode("RECTANGLE", {
      fills: [{ type: "SOLID", color: { r: 0, g: 1, b: 0 }, opacity: 1 }],
    });
    const beforeA = JSON.parse(JSON.stringify(a.fills));
    const beforeB = JSON.parse(JSON.stringify(b.fills));

    const { entry, store } = await run("set_fills", { node_ids: [a.id, b.id], color: "#0000FF" });

    expect(entry).toBeDefined();
    expect(entry!.id).toBe("s1/1");
    expect(entry!.sessionLabel).toBe("Claude A");
    expect(entry!.op).toBe("set_fills");
    expect(entry!.checkpoint).toBeNull();
    expect(entry!.partial).toBe(false);
    const na = entry!.nodes.find((n) => n.id === a.id)!;
    const nb = entry!.nodes.find((n) => n.id === b.id)!;
    expect(na.before.fills).toEqual(beforeA);
    expect(nb.before.fills).toEqual(beforeB);
    expect(na.after.fills).toEqual(a.fills);
    expect(nb.after.fills).toEqual(b.fills);
    expect((na.after.fills as any)[0].color).toEqual({ r: 0, g: 0, b: 1 });

    for (const n of [a, b]) {
      expect(JSON.parse(n.getPluginData(LAST_EDITED_BY_KEY))).toEqual({
        label: "Claude A",
        at: entry!.at,
      });
    }
    expect(store.get("s1/1")).toEqual(entry);
  });

  it("values are JSON clones, not live references", async () => {
    const a = m.addNode("RECTANGLE");
    const { entry } = await run("set_fills", { node_ids: [a.id], color: "#000000" });
    a.fills[0].color.r = 0.5;
    expect((entry!.nodes[0].after.fills as any)[0].color.r).toBe(0);
  });

  it("create_frame lists the new id in created, with after-values", async () => {
    const { entry, result } = await run("create_frame", { name: "Card", width: 200, height: 80 });
    const id = (result as any).nodeId;
    expect(entry!.created).toEqual([id]);
    const rec = entry!.nodes.find((n) => n.id === id)!;
    expect(rec.after).toMatchObject({ name: "Card", width: 200, height: 80 });
    expect(m.nodes.get(id)!.getPluginData(LAST_EDITED_BY_KEY)).not.toBe("");
  });

  it("delete_node lists {id,name,type} in removed", async () => {
    const a = m.addNode("RECTANGLE", { name: "Old" });
    const { entry } = await run("delete_node", { node_ids: [a.id] });
    expect(entry!.removed).toEqual([{ id: a.id, name: "Old", type: "RECTANGLE" }]);
    expect(a.removed).toBe(true);
  });

  it("every other journaled built-in records what it changed", async () => {
    const t = m.addNode("TEXT", { name: "Title", characters: "old", x: 1.5, width: 10.4 });
    const h = m.addNode("RECTANGLE", { name: "Hidden", visible: false });

    let r = await run("set_text", { node_ids: [t.id], text: "new" });
    expect(r.entry!.nodes[0]).toEqual({
      id: t.id,
      before: { characters: "old" },
      after: { characters: "new" },
    });

    r = await run("populate_text", { node_ids: [t.id], text: "lorem" });
    expect(r.entry!.nodes[0].after).toEqual({ characters: "lorem" });

    r = await run("move_node", { node_ids: [t.id], dy: 5 });
    expect(r.entry!.nodes[0]).toMatchObject({ before: { y: 0 }, after: { y: 5 } });

    r = await run("round_values", { node_ids: [t.id], dry_run: false });
    expect(r.entry!.nodes[0]).toMatchObject({
      before: { x: 1.5, width: 10.4 },
      after: { x: 2, width: 10 },
    });

    r = await run("resize_node", { node_ids: [t.id], width: 40 });
    expect(r.entry!.nodes[0]).toMatchObject({ before: { width: 10 }, after: { width: 40 } });

    r = await run("rename_layers", { node_ids: [t.id], prefix: "x-" });
    expect(r.entry!.nodes[0]).toMatchObject({
      before: { name: "Title" },
      after: { name: "x-Title" },
    });

    r = await run("clone_node", { node_id: t.id, x: 300, new_name: "Copy" });
    const cloneId = (r.result as any).cloneId;
    expect(r.entry!.created).toEqual([cloneId]);
    expect(r.entry!.nodes[0]).toMatchObject({ id: cloneId, after: { x: 300, name: "Copy" } });

    r = await run("remove_hidden", { node_ids: [h.id], dry_run: false });
    expect(r.entry!.removed).toEqual([{ id: h.id, name: "Hidden", type: "RECTANGLE" }]);

    const ids = r.store.list("s1").map((e) => e.op);
    expect(ids).toEqual([
      "remove_hidden",
      "clone_node",
      "rename_layers",
      "resize_node",
      "round_values",
      "move_node",
      "populate_text",
      "set_text",
    ]);
  });

  it("removed() ignores styles and other non-scene objects", () => {
    const w = beginEntry(session, "x", null);
    w.removed({ id: "S:1", type: "PAINT", name: "Brand", remove() {} } as any);
    const a = m.addNode("RECTANGLE", { name: "R" });
    w.removed(a as any);
    expect(w.commit().removed).toEqual([{ id: a.id, name: "R", type: "RECTANGLE" }]);
  });

  it("a page removed through the journal (execute_figma) records notJournaled 'page removal'", () => {
    const p2 = m.addPage("Old page");
    const w = beginEntry(session, "execute_figma", null);
    w.removed(p2 as any);
    const entry = w.commit();
    expect(entry.removed).toEqual([]);
    expect(entry.notJournaled).toEqual(["page removal"]);
  });

  it("delete_node refuses pages and the document: nothing is removed, the result says why", async () => {
    const p2 = m.addPage("Old page");
    const a = m.addNode("RECTANGLE");
    const { result, entry } = await run("delete_node", {
      node_ids: [p2.id, m.figma.root.id, a.id],
    });
    expect(p2.removed).toBe(false);
    expect(a.removed).toBe(true);
    expect((result as any).deleted).toBe(1);
    expect((result as any).refused).toEqual([p2.id, m.figma.root.id]);
    expect((result as any)._hint).toMatch(/pages|document/);
    expect(entry!.notJournaled).toEqual([]);
  });

  it("stamps lastEditedBy only after the entry is saved", async () => {
    const a = m.addNode("RECTANGLE");
    const writer = beginEntry(session, "set_fills", null);
    const failing = {
      ...createJournalStore(m.figma),
      save: () => {
        throw new Error("plugin data full");
      },
    };
    const out = await runWithJournal(writer, failing, async () => {
      writer.before(a as any, "x");
      a.x = 3;
      return "ok";
    });
    expect(out.journalError).toBe("plugin data full");
    expect(a.getPluginData(LAST_EDITED_BY_KEY)).toBe("");
  });

  it("figma.mixed is stored as __mixed__", () => {
    const a = m.addNode("TEXT", { characters: "hi" });
    a.fills = m.figma.mixed;
    const w = beginEntry(session, "x", null);
    w.before(a as any, "fills");
    a.fills = [];
    const e = w.commit();
    expect(e.nodes[0].before.fills).toBe("__mixed__");
    expect(e.nodes[0].after.fills).toEqual([]);
  });

  it("ignores non-scene objects (pages, styles)", () => {
    const w = beginEntry(session, "x", null);
    w.before(m.page as any, "name");
    w.before({ id: "S:1", type: "PAINT", name: "style" } as any, "name");
    expect(w.commit().nodes).toEqual([]);
  });

  it("a throwing op still commits a partial entry and names it in the error", async () => {
    const a = m.addNode("RECTANGLE");
    const writer = beginEntry(session, "move_node", null);
    const store = createJournalStore(m.figma);
    await expect(
      runWithJournal(writer, store, async () => {
        writer.before(a as any, "x");
        a.x = 5;
        throw new Error("boom");
      })
    ).rejects.toThrow(/^boom \(journal_entry s1\/1, partial\)$/);
    expect(store.get("s1/1")!.partial).toBe(true);
    expect(store.get("s1/1")!.nodes[0].after.x).toBe(5);
  });

  it("an op that changed nothing saves no entry", async () => {
    const { entry, store } = await run("set_fills", { node_ids: ["9:9"], color: "#000000" });
    expect(entry).toBeUndefined();
    expect(store.list()).toEqual([]);
  });

  it("shouldJournal: write ops only; journaled:false and dry runs are skipped", () => {
    expect(shouldJournal(getOperation("set_fills")!.manifest, {})).toBe(true);
    expect(shouldJournal(getOperation("reply_comment")!.manifest, {})).toBe(false);
    expect(shouldJournal(getOperation("lint_naming")!.manifest, {})).toBe(false);
    expect(shouldJournal(getOperation("remove_hidden")!.manifest, {})).toBe(false);
    expect(shouldJournal(getOperation("remove_hidden")!.manifest, { dry_run: false })).toBe(true);
  });
});

describe("created subtree (Ruling 24)", () => {
  it("created(id, node) records the node's descendants at that moment", () => {
    const mm = installMockFigma();
    const frame = mm.addNode("FRAME");
    const a = mm.addNode("RECTANGLE");
    const b = mm.addNode("TEXT");
    a.parent = frame;
    b.parent = a;
    frame.children = [a];
    a.children = [b];
    const w = beginEntry({ id: "sx", label: "C" }, "clone_node", null, {
      store: createJournalStore(mm.figma),
    });
    w.created(frame.id, frame as any);
    const later = mm.addNode("ELLIPSE");
    later.parent = frame;
    frame.children!.push(later);
    const e = w.commit();
    expect(e.created).toEqual([frame.id]);
    expect(e.createdSubtree).toEqual([a.id, b.id]);
  });
});
