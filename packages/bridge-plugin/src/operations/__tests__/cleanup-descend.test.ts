import { describe, it, expect, beforeEach } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import "../index"; // self-register all ops

// The cleanup writes (remove_hidden, round_values, rename_layers,
// populate_text, normalize_effects) given a selection or node_ids act on the
// targets and everything inside them, like the scan ops. Writes Figma forbids
// inside an instance are skipped and reported, never thrown.

let m: MockFigma;
let seq = 0;
const SESSION = { id: "s-descend", label: "Claude" };

beforeEach(() => {
  m = installMockFigma();
});

function dispatch(operation: string, params: Record<string, unknown>) {
  return dispatchRunOperation(
    { id: `c${++seq}`, type: "run_operation", operation, params, session: SESSION },
    { isHidden: () => false }
  ).then((out) => {
    if (!out.success) throw new Error(out.error);
    return out.result as any;
  });
}

/** Give a mock node Figma's findAll (every node inside it, depth first). */
function withFindAll(n: MockNode): MockNode {
  n.findAll = (pred?: (x: any) => boolean) => {
    const out: any[] = [];
    const walk = (k: any) => {
      for (const c of k.children ?? []) {
        if (!pred || pred(c)) out.push(c);
        walk(c);
      }
    };
    walk(n);
    return out;
  };
  return n;
}

/** A container node holding `kids` (created with addNode). */
function container(type: string, kids: MockNode[], props: Record<string, unknown> = {}) {
  const f = withFindAll(m.addNode(type, { children: [], ...props }));
  for (const k of kids) f.appendChild(k);
  return f;
}

/**
 * A layer inside an instance, as live Figma treats it: remove() and setting
 * x/y throw; rename, resize(), characters and effects are allowed overrides.
 */
function lockedInInstance(n: MockNode): void {
  n.remove = () => {
    throw new Error("Removing this node is not allowed");
  };
  for (const prop of ["x", "y"]) {
    let v = n[prop];
    Object.defineProperty(n, prop, {
      configurable: true,
      enumerable: true,
      get: () => v,
      set: (next) => {
        if (next !== v) {
          throw new Error("This property cannot be overridden in an instance: relative-transform");
        }
        v = next;
      },
    });
  }
}

const SHADOW = { type: "DROP_SHADOW", radius: 4, offset: { x: 0, y: 2 }, visible: true };

function effectStyles() {
  m.figma.getLocalEffectStylesAsync = async () => [];
  let n = 0;
  m.figma.createEffectStyle = () => ({ id: `S:new${++n}`, name: "", effects: [] });
  for (const node of m.nodes.values()) {
    node.setEffectStyleIdAsync = async (id: string) => {
      node.effectStyleId = id;
    };
  }
}

describe("remove_hidden acts inside the targets", () => {
  function frameWithHidden() {
    const h1 = m.addNode("RECTANGLE", { name: "h1", visible: false });
    const h2 = m.addNode("RECTANGLE", { name: "h2", visible: false });
    const v = m.addNode("RECTANGLE", { name: "v" });
    const f = container("FRAME", [h1, h2, v], { name: "Card" });
    return { f, h1, h2, v };
  }

  it("node_ids [frame]: the dry run lists its 2 hidden children", async () => {
    const { f, h1, h2 } = frameWithHidden();
    const out = await dispatch("remove_hidden", { node_ids: [f.id] });
    expect(out.count).toBe(2);
    expect(out.hidden.map((x: any) => x.nodeId)).toEqual([h1.id, h2.id]);
    expect(h1.removed || h2.removed).toBe(false);
  });

  it("dry_run false removes the hidden children, never the visible target", async () => {
    const { f, h1, h2, v } = frameWithHidden();
    const out = await dispatch("remove_hidden", { node_ids: [f.id], dry_run: false });
    expect(out.count).toBe(2);
    expect(h1.removed && h2.removed).toBe(true);
    expect(f.removed).toBe(false);
    expect(v.removed).toBe(false);
  });

  it("selection: the selected frame's hidden children", async () => {
    const { f } = frameWithHidden();
    m.page.selection = [f];
    const out = await dispatch("remove_hidden", { scope: "selection" });
    expect(out.count).toBe(2);
  });

  it("a hidden layer inside an instance is skipped, not thrown", async () => {
    const h1 = m.addNode("RECTANGLE", { name: "h1", visible: false });
    const ic = m.addNode("RECTANGLE", { name: "icon", visible: false });
    const inst = container("INSTANCE", [ic], { name: "Button" });
    lockedInInstance(ic);
    const f = container("FRAME", [h1, inst]);
    const out = await dispatch("remove_hidden", { node_ids: [f.id], dry_run: false });
    expect(h1.removed).toBe(true);
    expect(ic.removed).toBe(false);
    expect(out.count).toBe(1);
    expect(out.skipped).toEqual([
      { nodeId: ic.id, nodeName: "icon", reason: "inside an instance" },
    ]);
  });

  it("30 hidden children: dry_run false returns a plan and removes nothing", async () => {
    const kids = Array.from({ length: 30 }, () => m.addNode("RECTANGLE", { visible: false }));
    const f = container("FRAME", kids);
    const out = await dispatch("remove_hidden", { node_ids: [f.id], dry_run: false });
    expect(out._plan).toBeDefined();
    expect(out._plan.nodeIds).toHaveLength(30);
    expect(kids.some((k) => k.removed)).toBe(false);
    const dry = await dispatch("remove_hidden", { node_ids: [f.id] });
    expect(dry._plan).toBeUndefined();
    expect(dry.count).toBe(30);
  });

  it("page scope is unchanged: every hidden node on the page, once", async () => {
    const { h1, h2 } = frameWithHidden();
    const top = m.addNode("RECTANGLE", { visible: false });
    const out = await dispatch("remove_hidden", { scope: "page" });
    expect(out.hidden.map((x: any) => x.nodeId).sort()).toEqual([h1.id, h2.id, top.id].sort());
  });
});

// Auto-layout sets the x/y of its children and the size of anything that
// hugs or fills; Figma's resize() turns hug and fill into fixed. round_values
// leaves those values alone and keeps the sizing of an axis it does not round.
describe("round_values leaves auto-layout values alone", () => {
  /** resize() as live Figma does it: both axes become FIXED. */
  function liveResize(n: MockNode): MockNode {
    n.resize = (w: number, h: number) => {
      n.width = w;
      n.height = h;
      if ("layoutSizingHorizontal" in n) n.layoutSizingHorizontal = "FIXED";
      if ("layoutSizingVertical" in n) n.layoutSizingVertical = "FIXED";
    };
    return n;
  }
  function child(name: string, props: Record<string, unknown> = {}) {
    return liveResize(
      m.addNode("RECTANGLE", {
        name,
        x: 1.5,
        y: 2.5,
        width: 10.5,
        height: 20.25,
        layoutPositioning: "AUTO",
        layoutSizingHorizontal: "FIXED",
        layoutSizingVertical: "FIXED",
        ...props,
      })
    );
  }
  const row = (kids: MockNode[]) => container("FRAME", kids, { layoutMode: "HORIZONTAL" });

  it("child of an auto-layout frame: x/y left to the layout, fixed size rounded", async () => {
    const a = child("a");
    const f = row([a]);
    const dry = await dispatch("round_values", { node_ids: [f.id] });
    expect(dry.count).toBe(2);
    expect(dry.fractional.map((x: any) => x.property)).toEqual(["width", "height"]);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect([a.x, a.y, a.width, a.height]).toEqual([1.5, 2.5, 11, 20]);
    expect(out.left_to_layout).toBe(2);
    expect(out.summary).toContain("Left 2 values set by auto-layout or auto-size alone.");
  });

  it("auto-layout child inside an instance: x/y left to the layout, not skipped", async () => {
    const label = child("Label", { layoutSizingHorizontal: "HUG", layoutSizingVertical: "HUG" });
    lockedInInstance(label);
    const inst = container("INSTANCE", [label], { layoutMode: "HORIZONTAL" });
    const out = await dispatch("round_values", { node_ids: [inst.id], dry_run: false });
    expect(out.count).toBe(0);
    expect(out.skipped).toBeUndefined();
    expect(out.left_to_layout).toBe(4);
    expect([label.x, label.y]).toEqual([1.5, 2.5]);
  });

  it("absolute-positioned child: x/y are rounded", async () => {
    const a = child("a", { layoutPositioning: "ABSOLUTE" });
    const f = row([a]);
    await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect([a.x, a.y]).toEqual([2, 3]);
  });

  it("FILL width: not reported, stays FILL while the fixed height is rounded", async () => {
    const a = child("a", { layoutSizingHorizontal: "FILL" });
    const f = row([a]);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect(out.fractional.map((x: any) => x.property)).toEqual(["height"]);
    expect(a.layoutSizingHorizontal).toBe("FILL");
    expect(a.width).toBe(10.5);
    expect(a.height).toBe(20);
  });

  it("HUG frame: its size is not reported or resized", async () => {
    const a = child("hug", {
      x: 0,
      y: 0,
      layoutMode: "VERTICAL",
      layoutSizingHorizontal: "HUG",
      layoutSizingVertical: "HUG",
    });
    const f = row([a]);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect(out.count).toBe(0);
    expect([a.layoutSizingHorizontal, a.layoutSizingVertical]).toEqual(["HUG", "HUG"]);
  });

  it("auto-width text outside auto-layout: x/y rounded, size left to the text", async () => {
    const t = liveResize(
      m.addNode("TEXT", {
        name: "t",
        x: 1.5,
        y: 2.5,
        width: 64.3,
        height: 15.5,
        textAutoResize: "WIDTH_AND_HEIGHT",
      })
    );
    const h = liveResize(
      m.addNode("TEXT", {
        name: "h",
        x: 0,
        y: 0,
        width: 100.5,
        height: 15.5,
        textAutoResize: "HEIGHT",
      })
    );
    const f = container("FRAME", [t, h]);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect([t.x, t.y, t.width, t.height]).toEqual([2, 3, 64.3, 15.5]);
    expect([h.width, h.height]).toEqual([101, 15.5]);
    expect(out.left_to_layout).toBe(3);
  });

  it("30 auto-layout children with only layout-set fractions: no plan, nothing to round", async () => {
    const kids = Array.from({ length: 30 }, (_, i) => child(`k${i}`, { width: 10, height: 20 }));
    const f = row(kids);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect(out._plan).toBeUndefined();
    expect(out.count).toBe(0);
    expect(kids.every((k) => k.x === 1.5)).toBe(true);
  });
});

describe("round_values acts inside the targets", () => {
  function fractional(name: string) {
    return m.addNode("RECTANGLE", { name, x: 1.5, y: 2.5, width: 10.5, height: 20.25 });
  }

  it("node_ids [frame]: finds and rounds the 8 fractional values of its children", async () => {
    const a = fractional("a");
    const b = fractional("b");
    const f = container("FRAME", [a, b]);
    const dry = await dispatch("round_values", { node_ids: [f.id] });
    expect(dry.count).toBe(8);
    expect(a.x).toBe(1.5);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect(out.count).toBe(8);
    expect([a.x, a.y, a.width, a.height]).toEqual([2, 3, 11, 20]);
    expect([b.x, b.y, b.width, b.height]).toEqual([2, 3, 11, 20]);
  });

  it("inside an instance: width/height rounded, x/y skipped, nothing thrown", async () => {
    const a = fractional("a");
    const ic = fractional("icon");
    const inst = container("INSTANCE", [ic]);
    lockedInInstance(ic);
    const f = container("FRAME", [a, inst]);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect(out.count).toBe(6);
    expect(a.x).toBe(2);
    expect([ic.x, ic.y, ic.width, ic.height]).toEqual([1.5, 2.5, 11, 20]);
    expect(out.skipped).toEqual([
      { nodeId: ic.id, nodeName: "icon", reason: "inside an instance" },
    ]);
  });

  it("30 fractional children: a plan, nothing rounded", async () => {
    const kids = Array.from({ length: 30 }, (_, i) => fractional(`k${i}`));
    const f = container("FRAME", kids);
    const out = await dispatch("round_values", { node_ids: [f.id], dry_run: false });
    expect(out._plan.nodeIds).toHaveLength(30);
    expect(kids.every((k) => k.x === 1.5)).toBe(true);
  });

  it("page scope is unchanged", async () => {
    const a = fractional("a");
    container("FRAME", [a]);
    const out = await dispatch("round_values", { scope: "page" });
    expect(out.count).toBe(4);
  });
});

describe("rename_layers acts inside the targets", () => {
  const RENAME = { find: "^(Frame|Rectangle) \\d+$", replace: "Layer" };

  it("node_ids [frame]: renames its default-named children", async () => {
    const a = m.addNode("FRAME", { name: "Frame 12" });
    const b = m.addNode("RECTANGLE", { name: "Rectangle 3" });
    const t = m.addNode("TEXT", { name: "Title" });
    const f = container("FRAME", [a, b, t], { name: "Card" });
    const out = await dispatch("rename_layers", { node_ids: [f.id], ...RENAME });
    expect(out.renamed).toBe(2);
    expect([a.name, b.name, t.name, f.name]).toEqual(["Layer", "Layer", "Title", "Card"]);
  });

  it("a layer inside an instance is renamed too (a rename is an override)", async () => {
    const a = m.addNode("FRAME", { name: "Frame 1" });
    const ic = m.addNode("RECTANGLE", { name: "Rectangle 9" });
    const inst = container("INSTANCE", [ic], { name: "Button" });
    lockedInInstance(ic);
    const f = container("FRAME", [a, inst], { name: "Card" });
    const out = await dispatch("rename_layers", { node_ids: [f.id], ...RENAME });
    expect(out.renamed).toBe(2);
    expect(ic.name).toBe("Layer");
    expect(out.skipped).toBeUndefined();
  });

  it("30 default-named children: a plan, nothing renamed", async () => {
    const kids = Array.from({ length: 30 }, (_, i) => m.addNode("FRAME", { name: `Frame ${i}` }));
    const f = container("FRAME", kids, { name: "Card" });
    const out = await dispatch("rename_layers", { node_ids: [f.id], ...RENAME });
    expect(out._plan.nodeIds).toHaveLength(30);
    expect(kids.every((k, i) => k.name === `Frame ${i}`)).toBe(true);
  });

  it("page scope is unchanged", async () => {
    const a = m.addNode("FRAME", { name: "Frame 1" });
    container("FRAME", [a], { name: "Card" });
    const out = await dispatch("rename_layers", { scope: "page", ...RENAME });
    expect(out.renamed).toBe(1);
  });
});

describe("populate_text acts inside the targets", () => {
  it("node_ids [frame]: fills its text children, including text in an instance", async () => {
    const t1 = m.addNode("TEXT", { name: "t1" });
    const t2 = m.addNode("TEXT", { name: "t2" });
    const r = m.addNode("RECTANGLE");
    const label = m.addNode("TEXT", { name: "label" });
    const inst = container("INSTANCE", [label]);
    const f = container("FRAME", [t1, t2, r, inst]);
    const out = await dispatch("populate_text", { node_ids: [f.id], text: "Hi" });
    // Text in an instance is a normal override: it is filled too.
    expect(out.populated).toBe(3);
    expect([t1.characters, t2.characters, label.characters]).toEqual(["Hi", "Hi", "Hi"]);
  });

  it("30 text children: a plan, nothing filled", async () => {
    const kids = Array.from({ length: 30 }, () => m.addNode("TEXT"));
    const f = container("FRAME", kids);
    const out = await dispatch("populate_text", { node_ids: [f.id], text: "Hi" });
    expect(out._plan.nodeIds).toHaveLength(30);
    expect(kids.every((k) => k.characters === "")).toBe(true);
  });

  it("page scope is unchanged", async () => {
    const t1 = m.addNode("TEXT");
    container("FRAME", [t1]);
    const out = await dispatch("populate_text", { scope: "page", text: "Hi" });
    expect(out.populated).toBe(1);
  });
});

describe("normalize_effects acts inside the targets", () => {
  it("node_ids [frame]: groups its children with identical effects", async () => {
    const a = m.addNode("RECTANGLE", { effects: [SHADOW] });
    const b = m.addNode("RECTANGLE", { effects: [SHADOW] });
    const f = container("FRAME", [a, b]);
    effectStyles();
    const dry = await dispatch("normalize_effects", { node_ids: [f.id] });
    expect(dry.total_groups).toBe(1);
    expect(dry.groups[0].nodes.map((x: any) => x.nodeId)).toEqual([a.id, b.id]);
    const out = await dispatch("normalize_effects", { node_ids: [f.id], dry_run: false });
    expect(out.bound).toBe(2);
    expect(a.effectStyleId).toBe("S:new1");
  });

  it("selection (the default scope): the selected frame's children", async () => {
    const a = m.addNode("RECTANGLE", { effects: [SHADOW] });
    const b = m.addNode("RECTANGLE", { effects: [SHADOW] });
    const f = container("FRAME", [a, b]);
    effectStyles();
    m.page.selection = [f];
    const out = await dispatch("normalize_effects", {});
    expect(out.total_groups).toBe(1);
  });

  it("26 children: dry_run false returns a plan, nothing bound", async () => {
    const kids = Array.from({ length: 26 }, () => m.addNode("RECTANGLE", { effects: [SHADOW] }));
    const f = container("FRAME", kids);
    effectStyles();
    const out = await dispatch("normalize_effects", { node_ids: [f.id], dry_run: false });
    expect(out._plan.nodeIds).toHaveLength(26);
    expect(kids.every((k) => k.effectStyleId === undefined)).toBe(true);
  });

  it("page scope is unchanged", async () => {
    const a = m.addNode("RECTANGLE", { effects: [SHADOW] });
    const b = m.addNode("RECTANGLE", { effects: [SHADOW] });
    container("FRAME", [a, b]);
    effectStyles();
    const out = await dispatch("normalize_effects", { scope: "page" });
    expect(out.total_groups).toBe(1);
  });
});
