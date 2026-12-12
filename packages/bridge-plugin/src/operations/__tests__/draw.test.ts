import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import { createOperationContextAsync } from "../context";
import { getOperation } from "../registry";
import "../index"; // self-register all ops

let m: MockFigma;

function makeJournal() {
  return {
    before: vi.fn(),
    created: vi.fn(),
    removed: vi.fn(),
    untracked: vi.fn(),
  };
}

/** Run an op directly (execute only), optionally with a fake journal. */
async function run(name: string, params: Record<string, unknown>, journal?: any) {
  const h = getOperation(name)!;
  const ctx = await createOperationContextAsync(params, h.manifest.defaultScope ?? "page", {
    opName: name,
    journal,
  });
  return (await h.execute(ctx as any)) as any;
}

const SESSION = { id: "s-draw", label: "Claude" };
let seq = 0;
function dispatch(operation: string, params: Record<string, unknown>) {
  return dispatchRunOperation(
    { id: `d${++seq}`, type: "run_operation", operation, params, session: SESSION },
    { isHidden: () => false }
  );
}

const PRESET_POINTS: Record<string, Array<{ position: number; width: number }>> = {
  UNIFORM: [],
  TAPER: [
    { position: 0, width: 1 },
    { position: 1, width: 0 },
  ],
  MIRRORED_TAPER: [
    { position: 0, width: 0 },
    { position: 0.5, width: 1 },
    { position: 1, width: 0 },
  ],
};

/**
 * Live Figma `variableWidthStrokeProperties`: reads back with the profile's
 * points filled in; writing null throws; writing points with any profile but
 * CUSTOM throws "Unrecognized key".
 */
function liveVariableWidth(n: MockNode, initial: any): void {
  let value: any = { widthProfile: "UNIFORM", variableWidthPoints: [] };
  const write = (v: any) => {
    if (v === null || v === undefined || typeof v !== "object") {
      throw new Error(`Expected object, received ${v === null ? "null" : typeof v}`);
    }
    if ("variableWidthPoints" in v && v.widthProfile !== "CUSTOM") {
      throw new Error("Unrecognized key: variableWidthPoints");
    }
    value = {
      widthProfile: v.widthProfile,
      variableWidthPoints:
        v.widthProfile === "CUSTOM"
          ? JSON.parse(JSON.stringify(v.variableWidthPoints ?? []))
          : (PRESET_POINTS[v.widthProfile] ?? []).slice(),
    };
  };
  if (initial) write({ widthProfile: initial.widthProfile ?? "UNIFORM" });
  Object.defineProperty(n, "variableWidthStrokeProperties", {
    configurable: true,
    enumerable: true,
    get: () => JSON.parse(JSON.stringify(value)),
    set: write,
  });
}

function shape(props: Record<string, unknown> = {}): MockNode {
  const n = m.addNode("RECTANGLE", {
    strokes: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }],
    strokeWeight: 2,
    complexStrokeProperties: { type: "BASIC" },
    ...props,
  });
  liveVariableWidth(n, props.variableWidthStrokeProperties);
  n.setEffectStyleIdAsync = async (id: string) => {
    n.effectStyleId = id;
  };
  n.setFillsAsync = async (paints: any[]) => {
    n.fills = paints;
  };
  n.setStrokesAsync = async (paints: any[]) => {
    n.strokes = paints;
  };
  return n;
}

const SHADOW = { type: "DROP_SHADOW", radius: 4, offset: { x: 0, y: 2 }, visible: true };
const BG_BLUR = { type: "BACKGROUND_BLUR", radius: 10, visible: true };

beforeEach(() => {
  m = installMockFigma();
});

describe("registration", () => {
  it("registers the seven draw ops in category draw, Figma only", () => {
    for (const name of [
      "audit_strokes",
      "audit_effects",
      "apply_stroke_style",
      "normalize_effects",
      "create_repeat",
      "apply_pattern",
      "create_text_path",
    ]) {
      const h = getOperation(name);
      expect(h, name).toBeDefined();
      expect(h!.manifest.category).toBe("draw");
      expect(h!.manifest.editors).toBeUndefined();
    }
  });
});

describe("audit_strokes", () => {
  it("classifies stroke types and variable width", async () => {
    shape();
    shape({ complexStrokeProperties: { type: "DYNAMIC", frequency: 1, wiggle: 1, smoothen: 0 } });
    shape({
      complexStrokeProperties: { type: "BRUSH", brushType: "STRETCH", brushName: "HEIST" },
      variableWidthStrokeProperties: { widthProfile: "TAPER" },
    });
    shape({ complexStrokeProperties: { type: "BRUSH", brushType: "SCATTER", brushName: "OI" } });
    const legacy = shape({ strokeWeight: 5 });
    delete legacy.complexStrokeProperties;
    m.addNode("RECTANGLE", { strokes: [] });

    const out = await run("audit_strokes", { scope: "page" });
    expect(out.total_nodes).toBe(6);
    expect(out.counts).toEqual({ basic: 2, dynamic: 1, stretch: 1, scatter: 1, variable_width: 1 });
    expect(out.strokes).toHaveLength(5);
    const stretch = out.strokes.find((s: any) => s.type === "stretch");
    expect(stretch.variable_width).toBe(true);
    expect(stretch.weight).toBe(2);
    expect(out.strokes.find((s: any) => s.weight === 5).type).toBe("basic");
    expect(typeof out.summary).toBe("string");
  });
});

describe("audit_strokes scanning", () => {
  it("returns partial with next_offset when the budget is spent, and caps the list at 200", async () => {
    for (let i = 0; i < 2100; i++) shape();
    const out = await run("audit_strokes", { scope: "page", confirm: true, scan_budget_ms: 0 });
    expect(out.partial).toBe(true);
    expect(out.next_offset).toBe(2000);
    expect(out.strokes).toHaveLength(200);
    expect(out.total_strokes).toBe(2000);
    expect(out.counts.basic).toBe(2000);
    const rest = await run("audit_strokes", { scope: "page", confirm: true, start: 2000 });
    expect(rest.partial).toBeUndefined();
    expect(rest.total_strokes).toBe(100);
  });
});

describe("audit_effects", () => {
  it("costs a background blur plus shadow at 4 and lists it as heavy", async () => {
    const heavy = shape({ effects: [BG_BLUR, SHADOW] });
    shape({ effects: [SHADOW], effectStyleId: "S:1" });
    shape({ effects: [{ type: "LAYER_BLUR", radius: 4, visible: true }] });
    shape();

    const out = await run("audit_effects", { scope: "page" });
    expect(out.counts_by_type).toEqual({ BACKGROUND_BLUR: 1, DROP_SHADOW: 2, LAYER_BLUR: 1 });
    expect(out.heavy).toEqual([
      {
        nodeId: heavy.id,
        nodeName: heavy.name,
        types: ["BACKGROUND_BLUR", "DROP_SHADOW"],
        cost: 4,
      },
    ]);
    // heavy node and the layer-blur node have effects but no style; the shadow node is styled.
    expect(out.unstyled.map((u: any) => u.nodeId)).toContain(heavy.id);
    expect(out.unstyled).toHaveLength(2);
    expect(typeof out.summary).toBe("string");
  });

  it("adds 1 for a progressive blur", async () => {
    shape({
      effects: [{ type: "BACKGROUND_BLUR", blurType: "PROGRESSIVE", radius: 8, visible: true }],
    });
    const out = await run("audit_effects", { scope: "page" });
    expect(out.heavy).toHaveLength(1);
    expect(out.heavy[0].cost).toBe(4);
  });
});

describe("apply_stroke_style", () => {
  it("applies a taper preset", async () => {
    const n = shape();
    const journal = makeJournal();
    const out = await run("apply_stroke_style", { node_ids: [n.id], preset: "taper" }, journal);
    expect(out).toMatchObject({ updated: 1, preset: "taper" });
    expect(n.variableWidthStrokeProperties.widthProfile).toBe("TAPER");
    expect(journal.before).toHaveBeenCalledWith(n, "variableWidthStrokeProperties");
  });

  it("loads brushes once and applies a named stretch brush", async () => {
    const a = shape();
    const b = shape();
    const load = vi.fn(async () => {});
    m.figma.loadBrushesAsync = load;
    const out = await run("apply_stroke_style", {
      node_ids: [a.id, b.id],
      preset: "brush_stretch",
      brush_name: "NOIR",
    });
    expect(out).toMatchObject({ updated: 2, preset: "brush_stretch", brush: "NOIR" });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith("STRETCH");
    expect(a.complexStrokeProperties).toMatchObject({
      type: "BRUSH",
      brushType: "STRETCH",
      brushName: "NOIR",
    });
  });

  it("uses the first brush when none is named", async () => {
    const a = shape();
    m.figma.loadBrushesAsync = async () => {};
    const out = await run("apply_stroke_style", { node_ids: [a.id], preset: "brush_scatter" });
    expect(out.brush).toBe("BUBBLEGUM");
    expect(a.complexStrokeProperties).toMatchObject({ brushType: "SCATTER" });
  });

  it("returns unsupported for a brush preset when loadBrushesAsync is missing", async () => {
    const a = shape();
    const out = await run("apply_stroke_style", { node_ids: [a.id], preset: "brush_stretch" });
    expect(out.error).toBe("unsupported");
    expect(a.complexStrokeProperties).toEqual({ type: "BASIC" });
  });

  it("restores a node whose variable-width setter throws and reports it skipped", async () => {
    const bad = shape({
      complexStrokeProperties: { type: "DYNAMIC", frequency: 1, wiggle: 0, smoothen: 0 },
    });
    Object.defineProperty(bad, "variableWidthStrokeProperties", {
      configurable: true,
      get: () => null,
      set: () => {
        throw new Error("branching network");
      },
    });
    const good = shape();
    const out = await run("apply_stroke_style", { node_ids: [bad.id, good.id], preset: "taper" });
    expect(out.updated).toBe(1);
    expect(out.skipped).toEqual([{ node_id: bad.id, reason: "branching network" }]);
    expect(bad.complexStrokeProperties).toEqual({
      type: "DYNAMIC",
      frequency: 1,
      wiggle: 0,
      smoothen: 0,
    });
    expect(good.variableWidthStrokeProperties.widthProfile).toBe("TAPER");
  });

  it("basic and both brush presets update every node (null is never written)", async () => {
    m.figma.loadBrushesAsync = async () => {};
    for (const preset of ["basic", "brush_stretch", "brush_scatter"]) {
      const a = shape({ variableWidthStrokeProperties: { widthProfile: "TAPER" } });
      const b = shape();
      const out = await run("apply_stroke_style", { node_ids: [a.id, b.id], preset });
      expect(out, preset).toMatchObject({ updated: 2, skipped: [] });
      expect(a.variableWidthStrokeProperties.widthProfile, preset).toBe("UNIFORM");
    }
  });

  it("rollback restores a prior preset profile (points stripped on write)", async () => {
    m.figma.loadBrushesAsync = async () => {};
    const n = shape({ variableWidthStrokeProperties: { widthProfile: "MIRRORED_TAPER" } });
    let complex: any = { type: "BASIC" };
    Object.defineProperty(n, "complexStrokeProperties", {
      configurable: true,
      get: () => complex,
      set: (v: any) => {
        if (v.type === "BRUSH") throw new Error("branching network");
        complex = v;
      },
    });
    const out = await run("apply_stroke_style", { node_ids: [n.id], preset: "brush_stretch" });
    expect(out.skipped).toEqual([{ node_id: n.id, reason: "branching network" }]);
    expect(n.variableWidthStrokeProperties.widthProfile).toBe("MIRRORED_TAPER");
    expect(n.complexStrokeProperties).toEqual({ type: "BASIC" });
  });

  it("apply taper then revert restores the prior profile", async () => {
    const n = shape({ variableWidthStrokeProperties: { widthProfile: "MIRRORED_TAPER" } });
    const write = await dispatch("apply_stroke_style", { node_ids: [n.id], preset: "taper" });
    expect(write.success).toBe(true);
    expect(n.variableWidthStrokeProperties.widthProfile).toBe("TAPER");
    const out = await dispatch("revert", {});
    expect(out.success).toBe(true);
    expect((out as any).result.manual).toEqual([]);
    expect(n.variableWidthStrokeProperties.widthProfile).toBe("MIRRORED_TAPER");
  });

  it("revert restores a CUSTOM profile with its points", async () => {
    const n = shape();
    const custom = {
      widthProfile: "CUSTOM",
      variableWidthPoints: [
        { position: 0, width: 0.2 },
        { position: 1, width: 0.8 },
      ],
    };
    n.variableWidthStrokeProperties = custom;
    await dispatch("apply_stroke_style", { node_ids: [n.id], preset: "taper" });
    const out = await dispatch("revert", {});
    expect((out as any).result.manual).toEqual([]);
    expect(n.variableWidthStrokeProperties).toEqual(custom);
  });

  it("rejects an unknown preset", async () => {
    const a = shape();
    const out = await run("apply_stroke_style", { node_ids: [a.id], preset: "wavy" });
    expect(out).toMatchObject({ error: "invalid_param", param: "preset" });
  });

  it("over 26 nodes returns _plan and changes nothing", async () => {
    const nodes = Array.from({ length: 26 }, () => shape());
    const out = await dispatch("apply_stroke_style", {
      node_ids: nodes.map((n) => n.id),
      preset: "taper",
    });
    expect(out.success).toBe(true);
    expect((out as any).result._plan).toBeDefined();
    expect((out as any).result._plan.nodeIds).toHaveLength(26);
    expect(nodes.every((n) => n.variableWidthStrokeProperties.widthProfile === "UNIFORM")).toBe(
      true
    );
  });
});

describe("normalize_effects", () => {
  function twoEqual() {
    const a = shape({ effects: [{ ...SHADOW, radius: 4.001 }] });
    const b = shape({ effects: [{ ...SHADOW, radius: 4.004 }] });
    const c = shape({ effects: [{ ...SHADOW, radius: 12 }] });
    m.figma.getLocalEffectStylesAsync = async () => [];
    let n = 0;
    m.figma.createEffectStyle = () => ({ id: `S:new${++n}`, name: "", effects: [] });
    return { a, b, c };
  }

  it("dry run (default) changes nothing and returns one group for two equal nodes", async () => {
    const { a, b, c } = twoEqual();
    const create = vi.fn();
    m.figma.createEffectStyle = create;
    const out = await run("normalize_effects", { node_ids: [a.id, b.id, c.id] });
    expect(create).not.toHaveBeenCalled();
    expect(a.effectStyleId).toBeUndefined();
    expect(out.groups).toHaveLength(1);
    expect(out.groups[0].style).toBe("new:Effect/1");
    expect(out.groups[0].nodes.map((x: any) => x.nodeId)).toEqual([a.id, b.id]);
    expect(typeof out.groups[0].effects_summary).toBe("string");
  });

  it("dry_run false binds both nodes to one new style and journals effectStyleId", async () => {
    const { a, b, c } = twoEqual();
    const journal = makeJournal();
    const out = await run(
      "normalize_effects",
      { node_ids: [a.id, b.id, c.id], dry_run: false, name_prefix: "FX/" },
      journal
    );
    expect(a.effectStyleId).toBe("S:new1");
    expect(b.effectStyleId).toBe("S:new1");
    expect(c.effectStyleId).toBeUndefined();
    expect(out.groups[0].style).toBe("new:FX/1");
    expect(journal.before).toHaveBeenCalledWith(a, "effectStyleId");
    expect(journal.before).toHaveBeenCalledWith(b, "effectStyleId");
    expect(journal.created).not.toHaveBeenCalled();
    expect(journal.untracked).toHaveBeenCalledWith(a, "created effect style FX/1");
  });

  it("reuses an existing local style with equal effects", async () => {
    const a = shape({ effects: [SHADOW] });
    const b = shape({ effects: [SHADOW] });
    m.figma.getLocalEffectStylesAsync = async () => [
      { id: "S:9", name: "Shadow/Card", effects: [SHADOW] },
    ];
    const create = vi.fn();
    m.figma.createEffectStyle = create;
    const out = await run("normalize_effects", { node_ids: [a.id, b.id], dry_run: false });
    expect(create).not.toHaveBeenCalled();
    expect(out.groups[0].style).toBe("existing:Shadow/Card");
    expect(a.effectStyleId).toBe("S:9");
  });

  it("is a write only when dry_run is false (bulk plan over 26 nodes)", async () => {
    const nodes = Array.from({ length: 26 }, () => shape({ effects: [SHADOW] }));
    m.figma.getLocalEffectStylesAsync = async () => [];
    m.figma.createEffectStyle = () => ({ id: "S:x", name: "", effects: [] });
    const dry = await dispatch("normalize_effects", { node_ids: nodes.map((n) => n.id) });
    expect((dry as any).result._plan).toBeUndefined();
    expect((dry as any).result.groups).toHaveLength(1);
    const wet = await dispatch("normalize_effects", {
      node_ids: nodes.map((n) => n.id),
      dry_run: false,
    });
    expect((wet as any).result._plan.nodeIds).toHaveLength(26);
    expect(nodes.every((n) => n.effectStyleId === undefined)).toBe(true);
  });
});

describe("create_repeat", () => {
  function installTransformGroup() {
    const calls: any[] = [];
    m.figma.transformGroup = (nodes: any[], parent: any, index: number, mods: any[]) => {
      calls.push({ nodes, parent, index, mods });
      return m.addNode("TRANSFORM_GROUP", { children: nodes, transformModifiers: mods });
    };
    return calls;
  }

  it("creates a linear repeat with one modifier for N nodes and journals the group", async () => {
    const calls = installTransformGroup();
    const a = shape();
    const b = shape();
    const journal = makeJournal();
    const out = await run(
      "create_repeat",
      { node_ids: [a.id, b.id], count: 4, spacing: 24 },
      journal
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].mods).toEqual([
      {
        type: "REPEAT",
        repeatType: "LINEAR",
        axis: "HORIZONTAL",
        unitType: "PIXELS",
        offset: 24,
        count: 4,
      },
    ]);
    expect(out).toMatchObject({ type: "linear", count: 4 });
    expect(out.groupId).toBeDefined();
    expect(journal.created).toHaveBeenCalledWith(out.groupId);
  });

  it("creates a radial repeat with radius as the offset", async () => {
    const calls = installTransformGroup();
    const a = shape();
    await run("create_repeat", { node_ids: [a.id], type: "radial", count: 6, radius: 80 });
    expect(calls[0].mods[0]).toMatchObject({ repeatType: "RADIAL", offset: 80, count: 6 });
  });

  it("returns invalid_param when the nodes have different parents", async () => {
    installTransformGroup();
    const holder = m.addNode("FRAME");
    const a = shape();
    const b = shape();
    holder.appendChild(b);
    const out = await run("create_repeat", { node_ids: [a.id, b.id] });
    expect(out).toMatchObject({ error: "invalid_param", param: "node_ids" });
  });

  it("returns invalid_param for a count outside 2-100", async () => {
    installTransformGroup();
    const a = shape();
    expect(await run("create_repeat", { node_ids: [a.id], count: 1 })).toMatchObject({
      error: "invalid_param",
      param: "count",
    });
    expect(await run("create_repeat", { node_ids: [a.id], count: 101 })).toMatchObject({
      error: "invalid_param",
      param: "count",
    });
  });

  it("keeps the user's layers after revert: the group is not recorded as holding only created nodes", async () => {
    m.figma.transformGroup = (nodes: any[], parent: any, _i: number, mods: any[]) => {
      const g = m.addNode("TRANSFORM_GROUP", { transformModifiers: mods });
      for (const n of nodes) g.appendChild(n);
      return g;
    };
    const a = shape();
    const b = shape();
    const out = await dispatch("create_repeat", { node_ids: [a.id, b.id] });
    expect(out.success).toBe(true);
    const rev = await dispatch("revert", {});
    expect(rev.success).toBe(true);
    expect((rev as any).result.manual.length + (rev as any).result.skipped.length).toBeGreaterThan(
      0
    );
    expect(a.removed).toBe(false);
    expect(b.removed).toBe(false);
  });

  it("records the group id without a node (so revert never deletes the user's layers)", async () => {
    installTransformGroup();
    const a = shape();
    const journal = makeJournal();
    const out = await run("create_repeat", { node_ids: [a.id] }, journal);
    expect(journal.created).toHaveBeenCalledWith(out.groupId);
    expect(journal.untracked).toHaveBeenCalled();
  });

  it("returns invalid_param when transformGroup throws", async () => {
    m.figma.transformGroup = () => {
      throw new Error("cannot group instance children");
    };
    const a = shape();
    const out = await run("create_repeat", { node_ids: [a.id] });
    expect(out).toMatchObject({
      error: "invalid_param",
      param: "node_ids",
      reason: "cannot group instance children",
    });
    expect(out._hint).toBeDefined();
  });

  it("returns unsupported when transformGroup is missing", async () => {
    const a = shape();
    const out = await run("create_repeat", { node_ids: [a.id] });
    expect(out.error).toBe("unsupported");
  });

  it("over 26 nodes returns _plan and creates nothing", async () => {
    const calls = installTransformGroup();
    const nodes = Array.from({ length: 26 }, () => shape());
    const out = await dispatch("create_repeat", { node_ids: nodes.map((n) => n.id) });
    expect((out as any).result._plan).toBeDefined();
    expect(calls).toHaveLength(0);
  });
});

describe("apply_pattern", () => {
  it("replaces fills with one PatternPaint", async () => {
    const src = shape();
    const a = shape();
    const journal = makeJournal();
    const out = await run(
      "apply_pattern",
      { node_ids: [a.id], source_node_id: src.id, tile: "hex_h", scale: 2, spacing: 4 },
      journal
    );
    expect(out.updated).toBe(1);
    expect(a.fills).toEqual([
      {
        type: "PATTERN",
        sourceNodeId: src.id,
        tileType: "HORIZONTAL_HEXAGONAL",
        scalingFactor: 2,
        spacing: { x: 4, y: 4 },
        horizontalAlignment: "START",
      },
    ]);
    expect(journal.before).toHaveBeenCalledWith(a, "fills");
  });

  it("targets strokes", async () => {
    const src = shape();
    const a = shape();
    await run("apply_pattern", { node_ids: [a.id], source_node_id: src.id, target: "stroke" });
    expect(a.strokes[0]).toMatchObject({ type: "PATTERN", tileType: "RECTANGULAR" });
  });

  it("returns invalid_param when the source node does not exist", async () => {
    const a = shape();
    const out = await run("apply_pattern", { node_ids: [a.id], source_node_id: "9:999" });
    expect(out).toMatchObject({ error: "invalid_param", param: "source_node_id" });
  });

  it("rejects a source that is also a target", async () => {
    const src = shape();
    const a = shape();
    const out = await run("apply_pattern", { node_ids: [a.id, src.id], source_node_id: src.id });
    expect(out).toMatchObject({ error: "invalid_param", param: "source_node_id" });
    expect(a.fills[0].type).toBe("SOLID");
  });

  it("returns unsupported when setFillsAsync is missing on every node", async () => {
    const src = shape();
    const a = shape();
    delete a.setFillsAsync;
    const out = await run("apply_pattern", { node_ids: [a.id], source_node_id: src.id });
    expect(out.error).toBe("unsupported");
  });

  it("over 26 nodes returns _plan and changes nothing", async () => {
    const src = shape();
    const nodes = Array.from({ length: 26 }, () => shape());
    const out = await dispatch("apply_pattern", {
      node_ids: nodes.map((n) => n.id),
      source_node_id: src.id,
    });
    expect((out as any).result._plan).toBeDefined();
    expect(nodes.every((n) => n.fills[0].type === "SOLID")).toBe(true);
  });
});

describe("create_text_path", () => {
  it("creates a text path on a vector", async () => {
    const vec = m.addNode("VECTOR");
    const tp: any = { id: "9:1", characters: "", fontSize: 12 };
    const create = vi.fn(() => tp);
    const load = vi.fn(async () => {});
    m.figma.createTextPath = create;
    m.figma.loadFontAsync = load;
    const journal = makeJournal();
    const out = await run(
      "create_text_path",
      { node_id: vec.id, text: "Hello", font_size: 20 },
      journal
    );
    expect(create).toHaveBeenCalledWith(vec, 0, 0);
    expect(load).toHaveBeenCalledWith({ family: "Inter", style: "Regular" });
    expect(tp.characters).toBe("Hello");
    expect(tp.fontSize).toBe(20);
    expect(out).toEqual({ nodeId: "9:1" });
    expect(journal.created).toHaveBeenCalledWith("9:1", tp);
  });

  /** Live Figma: the vector is removed and the new TEXT_PATH lands on the page. */
  function liveCreateTextPath() {
    return vi.fn((vec: MockNode) => {
      vec.remove();
      const tp = m.addNode("TEXT_PATH", { x: vec.x, y: vec.y, characters: "" });
      let size = 12;
      Object.defineProperty(tp, "fontSize", {
        configurable: true,
        get: () => size,
        set: (v: any) => {
          if (typeof v !== "number") throw new Error(`Expected number, received ${v}`);
          size = v;
        },
      });
      return tp;
    });
  }

  it("puts the text path back in the vector's parent at the same index", async () => {
    const frame = m.addNode("FRAME");
    const before = m.addNode("RECTANGLE");
    const vec = m.addNode("VECTOR", { x: 10, y: 20 });
    const after = m.addNode("RECTANGLE");
    for (const c of [before, vec, after]) frame.appendChild(c);
    m.figma.createTextPath = liveCreateTextPath();
    m.figma.loadFontAsync = async () => {};
    const out = await run("create_text_path", { node_id: vec.id, text: "Hi" }, makeJournal());
    const tp = m.nodes.get(out.nodeId) as MockNode;
    expect(tp.parent).toBe(frame);
    expect(frame.children!.map((c) => c.id)).toEqual([before.id, tp.id, after.id]);
    expect([tp.x, tp.y]).toEqual([10, 20]);
  });

  it("notes the removed source vector as untracked so revert names the checkpoint", async () => {
    const vec = m.addNode("VECTOR");
    m.figma.createTextPath = liveCreateTextPath();
    m.figma.loadFontAsync = async () => {};
    const journal = makeJournal();
    const out = await run("create_text_path", { node_id: vec.id, text: "Hi" }, journal);
    expect(journal.created).toHaveBeenCalledWith(out.nodeId, expect.anything());
    expect(journal.untracked).toHaveBeenCalledWith(
      expect.anything(),
      "removed the source vector " + vec.id
    );
  });

  it("a vector on the page stays on the page", async () => {
    const vec = m.addNode("VECTOR");
    m.figma.createTextPath = liveCreateTextPath();
    m.figma.loadFontAsync = async () => {};
    const out = await run("create_text_path", { node_id: vec.id, text: "Hi" });
    const tp = m.nodes.get(out.nodeId) as MockNode;
    expect(tp.parent).toBe(m.figma.currentPage);
  });

  it("font_size null uses the default; a non-number is invalid_param and changes nothing", async () => {
    const vec = m.addNode("VECTOR");
    const create = liveCreateTextPath();
    m.figma.createTextPath = create;
    m.figma.loadFontAsync = async () => {};
    const out = await run("create_text_path", { node_id: vec.id, text: "Hi", font_size: null });
    expect(out.error).toBeUndefined();
    expect((m.nodes.get(out.nodeId) as MockNode).fontSize).toBe(16);
    const vec2 = m.addNode("VECTOR");
    const bad = await run("create_text_path", { node_id: vec2.id, text: "Hi", font_size: "big" });
    expect(bad).toMatchObject({ error: "invalid_param", param: "font_size" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(vec2.removed).toBe(false);
  });

  it("handles an in-place conversion (same id) with an untracked note, not created", async () => {
    const vec = m.addNode("VECTOR");
    m.figma.createTextPath = () => {
      vec.type = "TEXT_PATH";
      return vec;
    };
    const journal = makeJournal();
    const out = await run("create_text_path", { node_id: vec.id, text: "Hi" }, journal);
    expect(out).toEqual({ nodeId: vec.id });
    expect(journal.created).not.toHaveBeenCalled();
    expect(journal.untracked).toHaveBeenCalledWith(vec, expect.any(String));
  });

  it("returns invalid_param when createTextPath throws", async () => {
    const vec = m.addNode("VECTOR");
    m.figma.createTextPath = () => {
      throw new Error("not supported on this shape");
    };
    const out = await run("create_text_path", { node_id: vec.id, text: "x" });
    expect(out).toMatchObject({
      error: "invalid_param",
      param: "node_id",
      reason: "not supported on this shape",
    });
  });

  it("returns invalid_param for a non-vector node", async () => {
    const rect = m.addNode("RECTANGLE");
    m.figma.createTextPath = vi.fn();
    const out = await run("create_text_path", { node_id: rect.id, text: "x" });
    expect(out).toMatchObject({ error: "invalid_param", param: "node_id" });
  });

  it("returns unsupported when createTextPath is missing", async () => {
    const vec = m.addNode("VECTOR");
    const out = await run("create_text_path", { node_id: vec.id, text: "x" });
    expect(out.error).toBe("unsupported");
  });
});
