import { describe, it, expect, beforeEach, vi } from "vitest";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import { createJournalStore } from "../../journal/store";
import { fingerprintProps } from "../../journal/plan";
import { registerOperation } from "../registry";
import type { OperationContext } from "../context";
import type { JournaledProp } from "@pluginos/shared";
import "../index"; // self-register all ops

// Plan 4 journal props: each is captured by ctx.journal.before(), restored by
// `revert`, and read by plan fingerprints.

const SESSION = { id: "s-props", label: "Claude" };
const env = { isHidden: () => false };

const CHANGES: Array<{ prop: JournaledProp; before: unknown; after: unknown }> = [
  { prop: "strokeWeight", before: 1, after: 4 },
  { prop: "cornerRadius", before: 2, after: 12 },
  {
    prop: "complexStrokeProperties",
    before: { type: "SOLID" },
    after: { type: "SOLID", dashPattern: [4, 2] },
  },
  {
    prop: "variableWidthStrokeProperties",
    // Live shape: only a CUSTOM profile carries writable points.
    before: { widthProfile: "CUSTOM", variableWidthPoints: [{ position: 0, width: 1 }] },
    after: { widthProfile: "CUSTOM", variableWidthPoints: [{ position: 0, width: 3 }] },
  },
  { prop: "gridRowCount", before: 2, after: 5 },
  { prop: "gridColumnCount", before: 3, after: 6 },
  { prop: "gridRowGap", before: 8, after: 16 },
  { prop: "gridColumnGap", before: 8, after: 24 },
];

let m: MockFigma;
let seq = 0;

registerOperation({
  manifest: {
    name: "test_set_prop",
    description: "test op",
    category: "custom",
    kind: "write",
    touches: CHANGES.map((c) => c.prop).concat(["effectStyleId", "effects", "layoutMode"]),
    params: {},
    returns: "{}",
  },
  async execute(ctx: OperationContext) {
    const node: any = ctx.nodes[0];
    const prop = ctx.params.prop as string;
    if (prop === "multi") {
      ctx.journal?.before(node, "effects");
      ctx.journal?.before(node, "effectStyleId");
      node.effects = [{ type: "DROP_SHADOW" }];
      await node.setEffectStyleIdAsync("S:new,");
      return { ok: true };
    }
    if (prop === "grid_to_none" || prop === "none_to_grid") {
      for (const p of [
        "layoutMode",
        "gridRowCount",
        "gridColumnCount",
        "gridRowGap",
        "gridColumnGap",
      ])
        ctx.journal?.before(node, p as JournaledProp);
      node.layoutMode = prop === "none_to_grid" ? "GRID" : "NONE";
      return { ok: true };
    }
    if (prop === "corners") {
      ctx.journal?.before(node, "cornerRadius");
      node.topLeftRadius = 1;
      node.topRightRadius = 1;
      node.bottomLeftRadius = 1;
      node.bottomRightRadius = 1;
      node.cornerRadius = 1;
      return { ok: true };
    }
    if (prop === "animate") {
      ctx.journal?.untracked?.(node, "animation");
      ctx.journal?.untracked?.(node, "animation");
      return { ok: true };
    }
    ctx.journal?.before(node, prop as JournaledProp);
    if (prop === "effectStyleId") await node.setEffectStyleIdAsync(ctx.params.value);
    else node[prop] = ctx.params.value;
    return { ok: true };
  },
});

registerOperation({
  manifest: {
    name: "test_planned_corners",
    description: "test op",
    category: "custom",
    kind: "write",
    touches: ["cornerRadius"],
    params: {},
    returns: "{}",
  },
  async plan(ctx: OperationContext) {
    const ids = ctx.params.node_ids as string[];
    return { nodeIds: ids, pageIds: [], summary: "x", sample: [] };
  },
  async execute() {
    return { ok: true };
  },
});

beforeEach(() => {
  m = installMockFigma();
});

async function run(operation: string, params: Record<string, unknown>): Promise<any> {
  const out = await dispatchRunOperation(
    { id: `r${++seq}`, type: "run_operation", operation, params, session: SESSION },
    env
  );
  if (!out.success) throw new Error(out.error);
  return out.result;
}

describe("new journaled props", () => {
  for (const c of CHANGES) {
    it(`revert restores ${c.prop}`, async () => {
      const node = m.addNode("FRAME", { [c.prop]: c.before });
      const write = await run("test_set_prop", {
        node_ids: [node.id],
        prop: c.prop,
        value: c.after,
      });
      expect(node[c.prop]).toEqual(c.after);
      expect(write.journal_entry).toBeDefined();
      const out = await run("revert", {});
      expect(out.restored).toBe(1);
      expect(out.manual).toEqual([]);
      expect(node[c.prop]).toEqual(c.before);
    });
  }

  it("revert restores effectStyleId through setEffectStyleIdAsync", async () => {
    const node = m.addNode("FRAME", { effectStyleId: "S:old," });
    node.setEffectStyleIdAsync = vi.fn(async (id: string) => {
      node.effectStyleId = id;
    });
    await run("test_set_prop", { node_ids: [node.id], prop: "effectStyleId", value: "S:new," });
    expect(node.effectStyleId).toBe("S:new,");
    node.setEffectStyleIdAsync.mockClear();
    const out = await run("revert", {});
    expect(out.restored).toBe(1);
    expect(node.setEffectStyleIdAsync).toHaveBeenCalledWith("S:old,");
    expect(node.effectStyleId).toBe("S:old,");
  });

  it("plan fingerprints read the new props", () => {
    const props: JournaledProp[] = [...CHANGES.map((c) => c.prop), "effectStyleId"];
    expect(fingerprintProps(props)).toEqual(expect.arrayContaining(props));
  });

  it("restores effectStyleId after effects", async () => {
    const log: string[] = [];
    const node = m.addNode("FRAME", { effectStyleId: "S:old," });
    let effects: unknown = [];
    Object.defineProperty(node, "effects", {
      configurable: true,
      enumerable: true,
      get: () => effects,
      set: (v) => {
        log.push("effects");
        effects = v;
      },
    });
    node.setEffectStyleIdAsync = async (id: string) => {
      log.push("style");
      node.effectStyleId = id;
    };
    await run("test_set_prop", { node_ids: [node.id], prop: "multi" });
    log.length = 0;
    const out = await run("revert", {});
    expect(out.restored).toBe(1);
    expect(log).toEqual(["effects", "style"]);
    expect(node.effectStyleId).toBe("S:old,");
    expect(node.effects).toEqual([]);
  });

  describe("grid restore", () => {
    /** Counts read 0 and throw on write unless GRID; NONE -> GRID resets them to 2x2. */
    function gridFrame(mode: string, rows: number, cols: number) {
      const node = m.addNode("FRAME", { gridRowGap: 8, gridColumnGap: 8 });
      const state = { mode, rows, cols };
      Object.defineProperty(node, "layoutMode", {
        configurable: true,
        enumerable: true,
        get: () => state.mode,
        set: (x) => {
          if (x === "GRID" && state.mode !== "GRID") {
            state.rows = 2;
            state.cols = 2;
          }
          state.mode = x;
        },
      });
      for (const [p, k] of [
        ["gridRowCount", "rows"],
        ["gridColumnCount", "cols"],
      ] as const) {
        Object.defineProperty(node, p, {
          configurable: true,
          enumerable: true,
          get: () => (state.mode === "GRID" ? state[k] : 0),
          set: (x) => {
            if (state.mode !== "GRID") throw new Error(`${p} needs a GRID frame`);
            state[k] = x;
          },
        });
      }
      return node;
    }

    it("GRID 3x4 -> NONE: revert gives GRID 3x4 back with no manual entries", async () => {
      const node = gridFrame("GRID", 3, 4);
      await run("test_set_prop", { node_ids: [node.id], prop: "grid_to_none" });
      expect(node.layoutMode).toBe("NONE");
      const out = await run("revert", {});
      expect(out.restored).toBe(1);
      expect(out.manual).toEqual([]);
      expect([node.layoutMode, node.gridRowCount, node.gridColumnCount]).toEqual(["GRID", 3, 4]);
    });

    it("NONE -> GRID 2x2: revert gives NONE back with no manual entries", async () => {
      const node = gridFrame("NONE", 0, 0);
      await run("test_set_prop", { node_ids: [node.id], prop: "none_to_grid" });
      expect(node.layoutMode).toBe("GRID");
      const out = await run("revert", {});
      expect(out.restored).toBe(1);
      expect(out.manual).toEqual([]);
      expect(node.layoutMode).toBe("NONE");
    });
  });

  it("restores four different radii when cornerRadius was mixed", async () => {
    const node = m.addNode("RECTANGLE", {
      cornerRadius: m.figma.mixed,
      topLeftRadius: 1,
      topRightRadius: 2,
      bottomLeftRadius: 3,
      bottomRightRadius: 4,
    });
    await run("test_set_prop", { node_ids: [node.id], prop: "corners" });
    const out = await run("revert", {});
    expect(out.restored).toBe(1);
    expect(out.manual).toEqual([]);
    expect([
      node.topLeftRadius,
      node.topRightRadius,
      node.bottomLeftRadius,
      node.bottomRightRadius,
    ]).toEqual([1, 2, 3, 4]);
  });

  it("fingerprints include per-corner and per-side values", () => {
    expect(fingerprintProps(["cornerRadius"])).toEqual([
      "cornerRadius",
      "topLeftRadius",
      "topRightRadius",
      "bottomLeftRadius",
      "bottomRightRadius",
    ]);
    expect(fingerprintProps(["strokeWeight"])).toEqual([
      "strokeWeight",
      "strokeTopWeight",
      "strokeRightWeight",
      "strokeBottomWeight",
      "strokeLeftWeight",
    ]);
  });

  it("a per-corner human edit between plan and apply gives PLAN_STALE", async () => {
    const nodes = Array.from({ length: 26 }, () => m.addNode("RECTANGLE", { topRightRadius: 2 }));
    const params = { node_ids: nodes.map((n) => n.id), prop: "corners" };
    const first = await run("test_planned_corners", params);
    const plan = first._plan;
    nodes[3].topRightRadius = 9;
    const apply = await dispatchRunOperation(
      {
        id: "a",
        type: "run_operation",
        operation: "test_planned_corners",
        params: {
          ...params,
          _apply: { fingerprint: plan.fingerprint, nodeFingerprints: plan.nodeFingerprints },
        },
        session: SESSION,
      },
      env
    );
    expect(apply.success).toBe(false);
    expect((apply as any).error).toMatch(/^PLAN_STALE/);
  });

  it("untracked() lists a deduped entry in notJournaled and revert names the checkpoint", async () => {
    const node = m.addNode("FRAME");
    const write = await run("test_set_prop", { node_ids: [node.id], prop: "animate" });
    const entry = createJournalStore(m.figma).get(write.journal_entry)!;
    expect(entry.notJournaled).toEqual([`animation on ${node.id}`]);
    const out = await run("revert", {});
    expect(out.manual).toHaveLength(1);
    expect(out.manual[0].what).toContain(`animation on ${node.id}`);
    expect(out.manual[0].checkpoint).toBe(entry.checkpoint);
    expect(entry.checkpoint).not.toBeNull();
  });
});
