import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import { createJournalStore } from "../../journal/store";
import type { JournalEntry } from "../../journal/journal";
import "../index"; // self-register all ops

// Task 9: `revert` undoes a journaled write without clobbering edits made
// since; `journal` lists entries. Revert rule (global constraints): a value is
// restored only if the current value still equals the recorded after-value.

const S1 = { id: "s1", label: "Claude" };
const S2 = { id: "s2", label: "Cursor" };
const env = { isHidden: () => false };
const WHITE = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 }, opacity: 1 }];

let m: MockFigma;
let seq = 0;

beforeEach(() => {
  m = installMockFigma();
});

async function run(operation: string, params: Record<string, unknown>, session = S1): Promise<any> {
  const out = await dispatchRunOperation(
    { id: `r${++seq}`, type: "run_operation", operation, params, session },
    env
  );
  if (!out.success) throw new Error(out.error);
  return out.result;
}

function rects(n: number): MockNode[] {
  return Array.from({ length: n }, () => m.addNode("RECTANGLE"));
}

function journalKeys(): string[] {
  return Array.from(m.rootData.keys()).filter((k) => k.startsWith("pluginos/journal/"));
}

describe("revert after set_fills", () => {
  it("restores all 3 nodes", async () => {
    const nodes = rects(3);
    const write = await run("set_fills", { node_ids: nodes.map((n) => n.id), color: "#FF0000" });
    expect(nodes[0].fills[0].color).toEqual({ r: 1, g: 0, b: 0 });
    const out = await run("revert", {});
    expect(out.restored).toBe(3);
    expect(out.skipped).toEqual([]);
    expect(out.removed_created).toBe(0);
    expect(out.manual).toEqual([]);
    expect(out.reverted).toEqual([write.journal_entry]);
    for (const n of nodes) expect(n.fills).toEqual(WHITE);
  });

  it("skips a node a human changed since and restores the others", async () => {
    const nodes = rects(3);
    await run("set_fills", { node_ids: nodes.map((n) => n.id), color: "#FF0000" });
    const human = [{ type: "SOLID", color: { r: 0, g: 0, b: 1 }, opacity: 1 }];
    nodes[1].fills = human;
    const out = await run("revert", {});
    expect(out.restored).toBe(2);
    expect(out.skipped).toEqual([{ id: nodes[1].id, reason: "changed by someone since" }]);
    expect(nodes[0].fills).toEqual(WHITE);
    expect(nodes[1].fills).toEqual(human);
    expect(nodes[2].fills).toEqual(WHITE);
  });

  it("reports a deleted node as no longer existing, without throwing", async () => {
    m = installMockFigma({ strictRemoved: true });
    const nodes = rects(3);
    await run("set_fills", { node_ids: nodes.map((n) => n.id), color: "#FF0000" });
    nodes[2].remove();
    const out = await run("revert", {});
    expect(out.restored).toBe(2);
    expect(out.skipped).toEqual([{ id: nodes[2].id, reason: "no longer exists" }]);
    expect(nodes[0].fills).toEqual(WHITE);
    expect(nodes[1].fills).toEqual(WHITE);
  });

  it("is neither journaled nor checkpointed itself", async () => {
    const nodes = rects(2);
    await run("set_fills", { node_ids: nodes.map((n) => n.id), color: "#FF0000" });
    const keys = journalKeys().filter((k) => !k.endsWith("/index"));
    const checkpoints = m.checkpoints.length;
    const out = await run("revert", {});
    expect(out.journal_entry).toBeUndefined();
    expect(journalKeys().filter((k) => !k.endsWith("/index"))).toEqual(keys);
    expect(m.checkpoints.length).toBe(checkpoints);
  });
});

describe("revert of created nodes", () => {
  it("removes a frame from create_frame when it is unchanged", async () => {
    const created = await run("create_frame", { name: "Card", width: 200, height: 120 });
    const frame = m.nodes.get(created.nodeId)!;
    const out = await run("revert", {});
    expect(out.removed_created).toBe(1);
    expect(out.restored).toBe(0);
    expect(out.skipped).toEqual([]);
    expect(frame.removed).toBe(true);
  });

  it("keeps the frame (skipped) when it was renamed since", async () => {
    const created = await run("create_frame", { name: "Card" });
    const frame = m.nodes.get(created.nodeId)!;
    frame.name = "Card (edited)";
    const out = await run("revert", {});
    expect(out.removed_created).toBe(0);
    expect(out.skipped).toEqual([{ id: frame.id, reason: "changed by someone since" }]);
    expect(frame.removed).toBe(false);
    expect(frame.name).toBe("Card (edited)");
  });

  it("never restores a created node's before-values", async () => {
    const created = await run("create_frame", { name: "Card", width: 300 });
    const frame = m.nodes.get(created.nodeId)!;
    frame.name = "Mine";
    await run("revert", {});
    expect(frame.width).toBe(300);
  });

  it("skips created ids that no longer exist quietly (e.g. children removed with a parent)", async () => {
    const store = createJournalStore(m.figma);
    const parent = m.addNode("FRAME");
    const e = baseEntry("s1/1", {
      created: [parent.id, "9:1", "9:2"],
      nodes: [{ id: "9:1", before: {}, after: { name: "child" } }],
    });
    store.save(e);
    const out = await run("revert", { entry: "s1/1" });
    expect(out.removed_created).toBe(1);
    expect(out.skipped).toEqual([]);
    expect(parent.removed).toBe(true);
  });

  it("does not remove a created parent that holds a created child someone changed", async () => {
    const parent = m.addNode("FRAME", { name: "P" });
    const child = m.addNode("RECTANGLE", { name: "C" });
    child.parent = parent;
    parent.children = [child];
    m.page.children = m.page.children!.filter((c) => c !== child);
    const store = createJournalStore(m.figma);
    store.save(
      baseEntry("s1/1", {
        created: [parent.id, child.id],
        nodes: [
          { id: parent.id, before: {}, after: { name: "P" } },
          { id: child.id, before: {}, after: { name: "C" } },
        ],
      })
    );
    child.name = "C (edited)";
    const out = await run("revert", { entry: "s1/1" });
    expect(out.removed_created).toBe(0);
    expect(parent.removed).toBe(false);
    expect(child.removed).toBe(false);
    expect(out.skipped).toEqual(
      expect.arrayContaining([
        { id: child.id, reason: "changed by someone since" },
        { id: parent.id, reason: "changed by someone since" },
      ])
    );
  });
});

describe("revert: what it cannot restore", () => {
  it("delete_node: manual names the checkpoint, nothing is recreated", async () => {
    const [node] = rects(1);
    node.name = "Hero";
    await run("delete_node", { node_ids: [node.id] });
    const out = await run("revert", {});
    expect(out.restored).toBe(0);
    expect(out.manual).toHaveLength(1);
    expect(out.manual[0].checkpoint).toBe("PluginOS · Claude · delete_node");
    expect(out.manual[0].what).toContain("Hero");
    expect(node.removed).toBe(true);
  });

  it("a truncated entry: manual names the checkpoint, nothing is restored", async () => {
    const [node] = rects(1);
    node.name = "after";
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        checkpoint: "PluginOS · Claude · rename_layers",
        truncated: true,
        nodes: [{ id: node.id, before: {}, after: {} }],
        created: [node.id],
        omittedNodes: 40,
      })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(out.restored).toBe(0);
    expect(out.removed_created).toBe(0);
    expect(out.skipped).toEqual([]);
    expect(out.manual).toHaveLength(1);
    expect(out.manual[0].checkpoint).toBe("PluginOS · Claude · rename_layers");
    expect(node.removed).toBe(false);
    expect(node.name).toBe("after");
  });

  it("notJournaled items and partial entries go to manual", async () => {
    const [node] = rects(1);
    node.name = "after";
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        op: "execute_figma",
        checkpoint: null,
        partial: true,
        notJournaled: ["page removal", "constraints"],
        nodes: [{ id: node.id, before: { name: "before" }, after: { name: "after" } }],
      })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(out.restored).toBe(1);
    expect(node.name).toBe("before");
    const whats = out.manual.map((x: any) => x.what).join("\n");
    expect(whats).toContain("page removal");
    expect(whats).toContain("constraints");
    expect(whats).toContain("partial");
    for (const x of out.manual) expect(x.checkpoint).toBeNull();
  });

  it("a mixed before-value is never restored (manual), the other props are", async () => {
    const [node] = rects(1);
    node.name = "after";
    node.fills = [];
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        nodes: [
          {
            id: node.id,
            before: { name: "before", fills: "__mixed__" },
            after: { name: "after", fills: [] },
          },
        ],
      })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(out.restored).toBe(1);
    expect(node.name).toBe("before");
    expect(node.fills).toEqual([]);
    expect(out.manual).toHaveLength(1);
    expect(out.manual[0].what).toContain("fills");
  });

  it("restores width/height through resize()", async () => {
    const [node] = rects(1);
    await run("resize_node", { node_ids: [node.id], width: 300, height: 50 });
    const resize = vi.spyOn(node, "resize");
    const out = await run("revert", {});
    expect(out.restored).toBe(1);
    expect(resize).toHaveBeenCalledWith(100, 100);
    expect(node.width).toBe(100);
    expect(node.height).toBe(100);
  });

  it("restores a section's size through resizeWithoutConstraints (sections have no resize)", async () => {
    const [node] = rects(1);
    await run("resize_node", { node_ids: [node.id], width: 300, height: 50 });
    const rwc = vi.fn((w: number, h: number) => {
      node.width = w;
      node.height = h;
    });
    (node as any).resize = undefined;
    (node as any).resizeWithoutConstraints = rwc;
    const out = await run("revert", {});
    expect(out.restored).toBe(1);
    expect(rwc).toHaveBeenCalledWith(100, 100);
  });

  it("reaches a node on another page by loading that page, never all pages", async () => {
    const other = m.addPage("Other");
    const load = vi.spyOn(other, "loadAsync");
    const loadAll = vi.fn();
    m.figma.loadAllPagesAsync = loadAll;
    const [node] = rects(1);
    node.parent = other;
    await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    const out = await run("revert", {});
    expect(out.restored).toBe(1);
    expect(node.fills).toEqual(WHITE);
    expect(load).toHaveBeenCalled();
    expect(loadAll).not.toHaveBeenCalled();
  });
});

describe("revert: entries and sessions", () => {
  it("reverting the same entry twice: the second restores 0 and carries _note", async () => {
    const nodes = rects(2);
    const write = await run("set_fills", { node_ids: nodes.map((n) => n.id), color: "#FF0000" });
    const first = await run("revert", { entry: write.journal_entry });
    expect(first.restored).toBe(2);
    nodes[0].fills = [{ type: "SOLID", color: { r: 1, g: 0, b: 0 }, opacity: 1 }];
    const second = await run("revert", { entry: write.journal_entry });
    expect(second.restored).toBe(0);
    expect(typeof second._note).toBe("string");
    expect(second._note).toContain(write.journal_entry);
    expect(nodes[0].fills[0].color).toEqual({ r: 1, g: 0, b: 0 });
  });

  it("last: N reverts the calling session's newest N, newest first, skipping reverted ones", async () => {
    const [node] = rects(1);
    await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    await run("set_fills", { node_ids: [node.id], color: "#00FF00" });
    await run("set_fills", { node_ids: [node.id], color: "#0000FF" });
    const one = await run("revert", { last: 1 });
    expect(one.restored).toBe(1);
    expect(node.fills[0].color).toEqual({ r: 0, g: 1, b: 0 });
    // The reverted entry is skipped: the next two are reverted, newest first.
    const two = await run("revert", { last: 2 });
    expect(two.restored).toBe(2);
    expect(two.reverted).toEqual(["s1/2", "s1/1"]);
    expect(node.fills).toEqual(WHITE);
    const none = await run("revert", {});
    expect(none.restored).toBe(0);
    expect(typeof none._note).toBe("string");
  });

  it("last only uses the calling session's entries", async () => {
    const [a, b] = rects(2);
    await run("set_fills", { node_ids: [a.id], color: "#FF0000" }, S1);
    await run("set_fills", { node_ids: [b.id], color: "#FF0000" }, S2);
    const out = await run("revert", {}, S1);
    expect(out.reverted).toEqual(["s1/1"]);
    expect(a.fills).toEqual(WHITE);
    expect(b.fills[0].color).toEqual({ r: 1, g: 0, b: 0 });
  });

  it("entry may name another session's entry", async () => {
    const [b] = rects(1);
    const write = await run("set_fills", { node_ids: [b.id], color: "#FF0000" }, S2);
    const out = await run("revert", { entry: write.journal_entry }, S1);
    expect(out.restored).toBe(1);
    expect(b.fills).toEqual(WHITE);
  });

  it("an unknown entry fails", async () => {
    await expect(run("revert", { entry: "nope/1" })).rejects.toThrow(/nope\/1/);
  });
});

describe("journal", () => {
  it("lists the calling session's entries newest first, with counts", async () => {
    const nodes = rects(2);
    await run("set_fills", { node_ids: nodes.map((n) => n.id), color: "#FF0000" });
    await run("create_frame", { name: "Card" });
    await run("delete_node", { node_ids: [nodes[0].id] });
    const out = await run("journal", {});
    expect(out.entries.map((e: any) => e.op)).toEqual(["delete_node", "create_frame", "set_fills"]);
    const [del, create, fills] = out.entries;
    expect(fills).toMatchObject({
      id: "s1/1",
      sessionLabel: "Claude",
      nodes: 2,
      created: 0,
      removed: 0,
      checkpoint: "PluginOS · Claude · set_fills",
      partial: false,
      truncated: false,
    });
    expect(typeof fills.at).toBe("string");
    expect(create).toMatchObject({ created: 1, removed: 0 });
    expect(del).toMatchObject({ removed: 1 });
  });

  it("respects limit (default 10)", async () => {
    const [node] = rects(1);
    for (let i = 0; i < 12; i++) await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    expect((await run("journal", {})).entries).toHaveLength(10);
    const two = await run("journal", { limit: 2 });
    expect(two.entries.map((e: any) => e.id)).toEqual(["s1/12", "s1/11"]);
  });

  it("all_sessions: false hides other sessions' entries; true shows them", async () => {
    const [a] = rects(1);
    await run("set_fills", { node_ids: [a.id], color: "#FF0000" }, S1);
    await run("set_fills", { node_ids: [a.id], color: "#00FF00" }, S2);
    const mine = await run("journal", { all_sessions: false }, S1);
    expect(mine.entries.map((e: any) => e.id)).toEqual(["s1/1"]);
    const all = await run("journal", { all_sessions: true }, S1);
    expect(all.entries.map((e: any) => e.id).sort()).toEqual(["s1/1", "s2/1"]);
    expect(all.entries.find((e: any) => e.id === "s2/1").sessionLabel).toBe("Cursor");
  });

  it("shows reverted entries as reverted", async () => {
    const [a] = rects(1);
    await run("set_fills", { node_ids: [a.id], color: "#FF0000" });
    await run("revert", {});
    const out = await run("journal", {});
    expect(out.entries[0].reverted).toBe(true);
  });
});

function adopt(parent: MockNode, child: MockNode): void {
  if (child.parent && child.parent.children) {
    child.parent.children = child.parent.children.filter((c) => c !== child);
  }
  child.parent = parent;
  parent.children = [...(parent.children ?? []), child];
}

describe("revert never deletes human work inside a created node (Ruling 24)", () => {
  it("a human-added child keeps the frame", async () => {
    const created = await run("create_frame", { name: "Card" });
    const frame = m.nodes.get(created.nodeId)!;
    const human = m.addNode("TEXT", { name: "Mine" });
    adopt(frame, human);
    const out = await run("revert", {});
    expect(out.removed_created).toBe(0);
    expect(out.skipped).toEqual([{ id: frame.id, reason: "holds nodes it did not create" }]);
    expect(frame.removed).toBe(false);
    expect(human.removed).toBe(false);
  });

  it("a pre-existing node moved in keeps the frame", async () => {
    const existing = m.addNode("RECTANGLE", { name: "Old" });
    const created = await run("create_frame", { name: "Card" });
    const frame = m.nodes.get(created.nodeId)!;
    adopt(frame, existing);
    const out = await run("revert", {});
    expect(out.removed_created).toBe(0);
    expect(frame.removed).toBe(false);
    expect(existing.removed).toBe(false);
  });

  it("an entry whose created subtree did not fit the cap skips its created nodes", async () => {
    const frame = m.addNode("FRAME");
    createJournalStore(m.figma).save(
      baseEntry("s1/1", { created: [frame.id], createdSubtreeTruncated: true })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(out.removed_created).toBe(0);
    expect(out.skipped).toEqual([{ id: frame.id, reason: "changed by someone since" }]);
    expect(frame.removed).toBe(false);
  });

  it("clone_node revert still removes the clone with its copied children", async () => {
    const source = m.addNode("FRAME", { name: "Src" });
    const kid = m.addNode("RECTANGLE", { name: "Kid" });
    adopt(source, kid);
    source.clone = () => {
      const copy = m.addNode("FRAME", { name: "Src" });
      const copyKid = m.addNode("RECTANGLE", { name: "Kid" });
      adopt(copy, copyKid);
      return copy;
    };
    const cloned = await run("clone_node", { node_id: source.id, x: 500 });
    const copy = m.nodes.get(cloned.cloneId)!;
    const copyKid = copy.children![0];
    const out = await run("revert", {});
    expect(out.removed_created).toBe(1);
    expect(out.skipped).toEqual([]);
    expect(copy.removed).toBe(true);
    expect(source.removed).toBe(false);
    expect(kid.removed).toBe(false);
    expect(copyKid.parent).toBe(copy);
  });

  it("a created id without after-values next to human content is kept", async () => {
    const frame = m.addNode("FRAME");
    const human = m.addNode("TEXT");
    adopt(frame, human);
    createJournalStore(m.figma).save(
      baseEntry("s1/1", { op: "execute_figma", created: [frame.id], createdSubtree: [] })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(out.removed_created).toBe(0);
    expect(out.skipped).toEqual([{ id: frame.id, reason: "holds nodes it did not create" }]);
    expect(frame.removed).toBe(false);
    expect(human.removed).toBe(false);
  });
});

describe("revert: fix round 1 minors", () => {
  it("a truncated entry is not marked reverted; the note names the checkpoint", async () => {
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        checkpoint: "PluginOS · Claude · rename_layers",
        truncated: true,
        nodes: [{ id: "1:99", before: {}, after: {} }],
      })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(out.reverted).toEqual([]);
    expect(out._note).toContain("s1/1");
    expect(out._note).toContain("could not be reverted");
    expect(out._note).toContain("PluginOS · Claude · rename_layers");
    expect((await run("journal", {})).entries[0].reverted).toBe(false);
  });

  it("last: N keeps going when one entry fails; the error becomes a manual line", async () => {
    const [node] = rects(1);
    await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    const store = createJournalStore(m.figma);
    store.save(baseEntry("s1/2", { nodes: null as any }));
    const out = await run("revert", { last: 2 });
    expect(out.restored).toBe(1);
    expect(node.fills).toEqual(WHITE);
    expect(out.reverted).toEqual(["s1/1"]);
    expect(out.manual.some((x: any) => /s1\/2.*could not be reverted/.test(x.what))).toBe(true);
  });

  it("last below 1 is rejected", async () => {
    await expect(run("revert", { last: 0 })).rejects.toThrow(/last/);
    await expect(run("revert", { last: -2 })).rejects.toThrow(/last/);
    await expect(run("revert", { last: "two" })).rejects.toThrow(/last/);
  });

  it("boundVariables: only alias fields are restored, other object fields are skipped", async () => {
    const v = m.addVariable("space/md");
    const [node] = rects(1);
    const cp = { componentProperties: { label: { type: "VARIABLE_ALIAS", id: v.id } } };
    node.boundVariables = cp;
    node.setBoundVariable = vi.fn();
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        nodes: [
          {
            id: node.id,
            before: {
              boundVariables: {
                itemSpacing: { type: "VARIABLE_ALIAS", id: v.id },
                fills: [{ type: "VARIABLE_ALIAS", id: v.id }],
              },
            },
            after: { boundVariables: cp },
          },
        ],
      })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(out.restored).toBe(1);
    expect(node.setBoundVariable).toHaveBeenCalledTimes(1);
    expect(node.setBoundVariable).toHaveBeenCalledWith("itemSpacing", v);
  });
});

function baseEntry(id: string, extra: Partial<JournalEntry> = {}): JournalEntry {
  const sessionId = id.slice(0, id.lastIndexOf("/"));
  return {
    id,
    sessionId,
    sessionLabel: "Claude",
    op: "create_frame",
    at: new Date().toISOString(),
    checkpoint: "PluginOS · Claude · create_frame",
    nodes: [],
    created: [],
    removed: [],
    notJournaled: [],
    partial: false,
    truncated: false,
    ...extra,
  };
}

describe("revert: final fix wave", () => {
  it("a created node kept for holding foreign nodes says so; a value change keeps the old reason", async () => {
    const a = m.addNode("FRAME", { name: "A" });
    const b = m.addNode("FRAME", { name: "B" });
    adopt(a, m.addNode("TEXT", { name: "human" }));
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        created: [a.id, b.id],
        createdSubtree: [],
        nodes: [
          { id: a.id, before: {}, after: { name: "A" } },
          { id: b.id, before: {}, after: { name: "B" } },
        ],
      })
    );
    b.name = "B (edited)";
    const out = await run("revert", { entry: "s1/1" });
    expect(out.skipped).toEqual(
      expect.arrayContaining([
        { id: a.id, reason: "holds nodes it did not create" },
        { id: b.id, reason: "changed by someone since" },
      ])
    );
    expect(out.skipped).toHaveLength(2);
  });

  it("a copied child whose clone was kept gets the normal restore rule, not silence", async () => {
    // clone_node-like entry: clone C created with copied child K (createdSubtree);
    // the op then renamed K. Someone renamed C, so C is kept: K must be restored.
    const c = m.addNode("FRAME", { name: "C" });
    const k = m.addNode("RECTANGLE", { name: "K2" });
    adopt(c, k);
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        created: [c.id],
        createdSubtree: [k.id],
        nodes: [
          { id: c.id, before: {}, after: { name: "C" } },
          { id: k.id, before: { name: "K" }, after: { name: "K2" } },
        ],
      })
    );
    c.name = "C (edited)";
    const out = await run("revert", { entry: "s1/1" });
    expect(c.removed).toBe(false);
    expect(k.name).toBe("K");
    expect(out.restored).toBe(1);
    expect(out.skipped).toEqual([{ id: c.id, reason: "changed by someone since" }]);
  });

  it("a copied child changed since, inside a kept clone, is reported as skipped", async () => {
    const c = m.addNode("FRAME", { name: "C" });
    const k = m.addNode("RECTANGLE", { name: "K2" });
    adopt(c, k);
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        created: [c.id],
        createdSubtree: [k.id],
        nodes: [
          { id: c.id, before: {}, after: { name: "C" } },
          { id: k.id, before: { name: "K" }, after: { name: "K2" } },
        ],
      })
    );
    c.name = "C (edited)";
    k.name = "K (human)";
    const out = await run("revert", { entry: "s1/1" });
    expect(k.name).toBe("K (human)");
    expect(out.skipped).toEqual(
      expect.arrayContaining([
        { id: c.id, reason: "changed by someone since" },
        { id: k.id, reason: "changed by someone since" },
      ])
    );
  });

  it("a copied child removed with its reverted clone is not reported", async () => {
    const c = m.addNode("FRAME", { name: "C" });
    const k = m.addNode("RECTANGLE", { name: "K2" });
    adopt(c, k);
    createJournalStore(m.figma).save(
      baseEntry("s1/1", {
        created: [c.id],
        createdSubtree: [k.id],
        nodes: [
          { id: c.id, before: {}, after: { name: "C" } },
          { id: k.id, before: { name: "K" }, after: { name: "K2" } },
        ],
      })
    );
    const out = await run("revert", { entry: "s1/1" });
    expect(c.removed).toBe(true);
    expect(out.removed_created).toBe(1);
    expect(out.skipped).toEqual([]);
    expect(out.restored).toBe(0);
  });

  it("last: N stops when its window holds a truncated entry: nothing changes, the checkpoint is named", async () => {
    const [node] = rects(1);
    await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    createJournalStore(m.figma).save(
      baseEntry("s1/2", {
        checkpoint: "PluginOS · Claude · rename_layers",
        truncated: true,
        nodes: [{ id: "1:99", before: {}, after: {} }],
      })
    );
    const out = await run("revert", {});
    expect(out.error).toBe("entry_not_revertable");
    expect(out.reverted).toEqual([]);
    expect(node.fills).not.toEqual(WHITE);
    expect(out._hint).toContain("s1/2");
    expect(out._hint).toContain("PluginOS · Claude · rename_layers");
    expect(out._hint).toContain("entry");
  });

  it("last: N also stops when the truncated entry is older than the newest, within N", async () => {
    const [node] = rects(1);
    createJournalStore(m.figma).save(baseEntry("s1/1", { truncated: true, checkpoint: null }));
    await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    const out = await run("revert", { last: 2 });
    expect(out.error).toBe("entry_not_revertable");
    expect(out.reverted).toEqual([]);
    expect(node.fills).not.toEqual(WHITE);
    expect(out._hint).toContain("no checkpoint was taken");
  });

  it("a truncated entry outside the last-N window does not block reverting newer ones", async () => {
    const [node] = rects(1);
    createJournalStore(m.figma).save(baseEntry("s1/1", { truncated: true }));
    await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    const out = await run("revert", {});
    expect(out.error).toBeUndefined();
    expect(out.reverted).toHaveLength(1);
    expect(node.fills).toEqual(WHITE);
  });

  it("an explicit entry still reverts an older entry past a truncated newest one", async () => {
    const [node] = rects(1);
    await run("set_fills", { node_ids: [node.id], color: "#FF0000" });
    createJournalStore(m.figma).save(baseEntry("s1/2", { truncated: true }));
    const out = await run("revert", { entry: "s1/1" });
    expect(out.reverted).toEqual(["s1/1"]);
    expect(node.fills).toEqual(WHITE);
  });
});
