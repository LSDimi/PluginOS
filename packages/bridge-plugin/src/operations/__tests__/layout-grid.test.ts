import { describe, it, expect, beforeEach } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import { getOperation } from "../index"; // also self-registers all ops

const SESSION = { id: "s-grid", label: "Claude" };
const env = { isHidden: () => false };

let m: MockFigma;
let seq = 0;

beforeEach(() => {
  m = installMockFigma();
});

async function run(operation: string, params: Record<string, unknown>): Promise<any> {
  const out = await dispatchRunOperation(
    { id: `g${++seq}`, type: "run_operation", operation, params, session: SESSION },
    env
  );
  if (!out.success) throw new Error(out.error);
  return out.result;
}

/** Children positioned at the given [x, y] (80x40 each) inside `parent`. */
function place(parent: MockNode, points: Array<[number, number]>): MockNode[] {
  return points.map(([x, y], i) => {
    const c = m.addNode("RECTANGLE", { name: `c${i}`, x, y, width: 80, height: 40 });
    parent.appendChild(c);
    return c;
  });
}

/**
 * Model real Figma grid props (plan-4-live-facts): on a non-GRID frame the
 * row/column counts READ 0 and WRITING them throws; gaps are writable in any
 * mode; flipping NONE -> GRID gives a 2x2 grid.
 */
function modelRealGrid(f: MockNode, gaps: { row: number; column: number } = { row: 0, column: 0 }) {
  let mode = "NONE";
  let rows = 2;
  let cols = 2;
  Object.defineProperty(f, "layoutMode", {
    configurable: true,
    enumerable: true,
    get: () => mode,
    set: (v: string) => {
      if (v === "GRID" && mode !== "GRID") {
        rows = 2;
        cols = 2;
      }
      mode = v;
    },
  });
  const count = (get: () => number, set: (n: number) => void) => ({
    configurable: true,
    enumerable: true,
    get: () => (mode === "GRID" ? get() : 0),
    set: (v: number) => {
      if (mode !== "GRID") throw new Error("grid counts need layoutMode GRID");
      set(v);
    },
  });
  Object.defineProperty(
    f,
    "gridRowCount",
    count(
      () => rows,
      (n) => (rows = n)
    )
  );
  Object.defineProperty(
    f,
    "gridColumnCount",
    count(
      () => cols,
      (n) => (cols = n)
    )
  );
  (f as any).gridRowGap = gaps.row;
  (f as any).gridColumnGap = gaps.column;
}

function twoByTwo(extra: Record<string, unknown> = {}): MockNode {
  const f = m.addNode("FRAME", {
    name: "Cards",
    layoutMode: "NONE",
    gridRowCount: 1,
    gridColumnCount: 1,
    gridRowGap: 0,
    gridColumnGap: 0,
    ...extra,
  });
  modelRealGrid(f);
  place(f, [
    [0, 0],
    [96, 0],
    [0.5, 56],
    [96, 56],
  ]);
  return f;
}

describe("audit_grid_layouts", () => {
  it("lists one GRID frame and one 2x2 candidate", async () => {
    m.addNode("FRAME", {
      name: "Real grid",
      layoutMode: "GRID",
      gridRowCount: 3,
      gridColumnCount: 4,
      gridRowGap: 8,
      gridColumnGap: 12,
    });
    twoByTwo();
    const out = await run("audit_grid_layouts", { scope: "page" });
    expect(out.grids).toEqual([
      {
        nodeId: expect.any(String),
        nodeName: "Real grid",
        rows: 3,
        columns: 4,
        row_gap: 8,
        column_gap: 12,
      },
    ]);
    expect(out.candidates).toEqual([
      { nodeId: expect.any(String), nodeName: "Cards", rows: 2, columns: 2 },
    ]);
    expect(typeof out.summary).toBe("string");
  });

  it("does not flag rows with uneven counts or fewer than 4 children", async () => {
    const lShape = m.addNode("FRAME", { name: "L", layoutMode: "NONE" });
    place(lShape, [
      [0, 0],
      [96, 0],
      [0, 56],
    ]);
    const uneven = m.addNode("FRAME", { name: "Uneven", layoutMode: "NONE" });
    place(uneven, [
      [0, 0],
      [96, 0],
      [192, 0],
      [0, 56],
    ]);
    const out = await run("audit_grid_layouts", { scope: "page" });
    expect(out.candidates).toEqual([]);
  });
});

describe("convert_to_grid", () => {
  it("converts a 2x2 candidate to GRID and the journal can revert it", async () => {
    const f = twoByTwo();
    const out = await run("convert_to_grid", { node_id: f.id });
    expect(out).toMatchObject({ nodeId: f.id, rows: 2, columns: 2 });
    expect(f.layoutMode).toBe("GRID");
    expect(f.gridRowCount).toBe(2);
    expect(f.gridColumnCount).toBe(2);
    expect(f.gridColumnGap).toBe(16);
    expect(f.gridRowGap).toBe(16);
    expect(out.journal_entry).toBeDefined();
    const rev = await run("revert", {});
    expect(rev.restored).toBeGreaterThan(0);
    expect(f.layoutMode).toBe("NONE");
    expect(f.gridRowCount).toBe(0);
    expect(f.gridColumnCount).toBe(0);
    expect(f.gridRowGap).toBe(0);
    expect(f.gridColumnGap).toBe(0);
    expect(rev.manual ?? []).toEqual([]);
  });

  it("honours explicit columns and gap", async () => {
    const f = m.addNode("FRAME", {
      layoutMode: "NONE",
      gridRowCount: 1,
      gridColumnCount: 1,
      gridRowGap: 0,
      gridColumnGap: 0,
    });
    place(f, [
      [0, 0],
      [0, 10],
      [0, 20],
      [0, 30],
      [0, 40],
    ]);
    const out = await run("convert_to_grid", { node_id: f.id, columns: 2, gap: 4 });
    expect(out).toMatchObject({ rows: 3, columns: 2 });
    expect(f.gridRowGap).toBe(4);
    expect(f.gridColumnGap).toBe(4);
  });

  it("returns not_grid_like for a 3-child L-shape", async () => {
    const f = m.addNode("FRAME", {
      layoutMode: "NONE",
      gridRowCount: 1,
      gridColumnCount: 1,
    });
    place(f, [
      [0, 0],
      [96, 0],
      [0, 56],
    ]);
    const out = await run("convert_to_grid", { node_id: f.id });
    expect(out.error).toBe("not_grid_like");
    expect(typeof out._hint).toBe("string");
    expect(f.layoutMode).toBe("NONE");
  });

  it("returns unsupported without the grid API", async () => {
    const f = m.addNode("FRAME", { layoutMode: "NONE" });
    place(f, [
      [0, 0],
      [96, 0],
      [0, 56],
      [96, 56],
    ]);
    const out = await run("convert_to_grid", { node_id: f.id });
    expect(out.error).toBe("unsupported");
    expect(f.layoutMode).toBe("NONE");
  });
});

describe("audit_slots", () => {
  it("reports a slot with ABOVE_MAX", async () => {
    const inst = m.addNode("INSTANCE", { name: "Card instance" });
    const slot = m.addNode("SLOT", { name: "Content", limitViolations: ["ABOVE_MAX"] });
    inst.appendChild(slot);
    slot.appendChild(m.addNode("FRAME"));
    const ok = m.addNode("SLOT", { name: "Fine", limitViolations: [] });
    inst.appendChild(ok);
    const out = await run("audit_slots", { scope: "page" });
    expect(out.slots).toHaveLength(2);
    expect(out.slots[0]).toMatchObject({
      nodeId: slot.id,
      nodeName: "Content",
      component: "Card instance",
      children: 1,
      violations: ["ABOVE_MAX"],
    });
    expect(out.with_violations).toBe(1);
  });
});

function instanceWithSlot(): { inst: MockNode; slot: MockNode } {
  const inst = m.addNode("INSTANCE", { name: "Card" });
  inst.findAll = (cb: (n: MockNode) => boolean) =>
    (inst.children ?? []).filter((c: MockNode) => cb(c));
  const slot = m.addNode("SLOT", { name: "Body", limitViolations: [] });
  inst.appendChild(slot);
  return { inst, slot };
}

describe("fill_slot", () => {
  it("appends a clone into the slot and journals it", async () => {
    const { inst, slot } = instanceWithSlot();
    const src = m.addNode("FRAME", { name: "Source" });
    const out = await run("fill_slot", { instance_id: inst.id, source_node_ids: [src.id] });
    expect(out).toMatchObject({ slot: "Body", added: 1 });
    expect(slot.children).toHaveLength(1);
    expect(slot.children![0].name).toBe("Source");
    expect(slot.children![0].id).not.toBe(src.id);
    expect(out.journal_entry).toBeDefined();
    const rev = await run("revert", {});
    expect(rev.removed_created).toBe(1);
    expect(slot.children).toHaveLength(0);
  });

  it("picks a slot by name and returns no_slot for an unknown name", async () => {
    const { inst } = instanceWithSlot();
    const src = m.addNode("FRAME");
    const out = await run("fill_slot", {
      instance_id: inst.id,
      slot_name: "Nope",
      source_node_ids: [src.id],
    });
    expect(out.error).toBe("no_slot");
  });

  it("returns no_slot for an instance without slots", async () => {
    const inst = m.addNode("INSTANCE");
    inst.findAll = () => [];
    const src = m.addNode("FRAME");
    const out = await run("fill_slot", { instance_id: inst.id, source_node_ids: [src.id] });
    expect(out.error).toBe("no_slot");
    expect(typeof out._hint).toBe("string");
  });

  it("returns unsupported when the instance cannot be searched for slots", async () => {
    const inst = m.addNode("INSTANCE");
    const src = m.addNode("FRAME");
    const out = await run("fill_slot", { instance_id: inst.id, source_node_ids: [src.id] });
    expect(out.error).toBe("unsupported");
  });

  it("returns a plan for 26 source nodes and changes nothing", async () => {
    const { inst, slot } = instanceWithSlot();
    const sources = Array.from({ length: 26 }, () => m.addNode("FRAME"));
    const out = await run("fill_slot", {
      instance_id: inst.id,
      source_node_ids: sources.map((s) => s.id),
    });
    expect(out._plan).toBeDefined();
    expect(out._plan.nodeIds).toHaveLength(26);
    expect(slot.children ?? []).toHaveLength(0);
  });
});

describe("convert_to_grid hardening", () => {
  it("journals every grid prop before layoutMode flips", async () => {
    const f = twoByTwo();
    (f as any).gridRowGap = 4;
    (f as any).gridColumnGap = 6;
    await run("convert_to_grid", { node_id: f.id });
    expect(f.layoutMode).toBe("GRID");
    const rev = await run("revert", {});
    expect(f.layoutMode).toBe("NONE");
    expect([f.gridRowGap, f.gridColumnGap]).toEqual([4, 6]);
    expect([f.gridRowCount, f.gridColumnCount]).toEqual([0, 0]);
    expect(rev.manual ?? []).toEqual([]);
  });

  it("returns unsupported and keeps child order when the write throws", async () => {
    const f = m.addNode("FRAME", {
      gridRowCount: 1,
      gridColumnCount: 1,
      gridRowGap: 0,
      gridColumnGap: 0,
    });
    Object.defineProperty(f, "layoutMode", {
      configurable: true,
      enumerable: true,
      get: () => "NONE",
      set: () => {
        throw new Error("no grid here");
      },
    });
    const kids = place(f, [
      [96, 0],
      [0, 0],
      [0, 56],
      [96, 56],
    ]);
    const out = await run("convert_to_grid", { node_id: f.id });
    expect(out.error).toBe("unsupported");
    expect(f.children).toEqual(kids);
  });

  it("reorders children into reading order and reports it untracked", async () => {
    const f = m.addNode("FRAME", {
      layoutMode: "NONE",
      gridRowCount: 1,
      gridColumnCount: 1,
      gridRowGap: 0,
      gridColumnGap: 0,
    });
    const kids = place(f, [
      [96, 0],
      [0, 0],
      [0, 56],
      [96, 56],
    ]);
    const untracked: string[] = [];
    const ctx: any = {
      params: { node_id: f.id },
      figma: m.figma,
      journal: {
        before() {},
        created() {},
        untracked: (_n: any, what: string) => untracked.push(what),
      },
    };
    const out: any = await getOperation("convert_to_grid")!.execute(ctx);
    expect(out.rows).toBe(2);
    expect(f.children).toEqual([kids[1], kids[0], kids[2], kids[3]]);
    expect(untracked).toEqual(["child order"]);
  });

  it("returns already_grid and not_found", async () => {
    const g = m.addNode("FRAME", { layoutMode: "GRID", gridRowCount: 1, gridColumnCount: 1 });
    g.children = [];
    expect((await run("convert_to_grid", { node_id: g.id })).error).toBe("already_grid");
    expect((await run("convert_to_grid", { node_id: "9:9" })).error).toBe("not_found");
  });

  it("clusters within 1 px but not 1.5 px", async () => {
    const mk = (dx: number) => {
      const f = m.addNode("FRAME", { name: `dx${dx}`, layoutMode: "NONE" });
      place(f, [
        [0, 0],
        [96, 0],
        [dx, 56],
        [96, 56],
      ]);
      return f;
    };
    mk(1);
    mk(1.5);
    const out = await run("audit_grid_layouts", { scope: "page" });
    expect(out.candidates.map((c: any) => c.nodeName)).toEqual(["dx1"]);
  });
});

describe("convert_to_grid live wrap and rollback", () => {
  /**
   * A HORIZONTAL + WRAP frame modelled on live Figma: leaving HORIZONTAL drops
   * WRAP to NO_WRAP, and WRAP can only be set on a HORIZONTAL frame.
   */
  function wrapFrame(): MockNode {
    const f = m.addNode("FRAME", { itemSpacing: 16, counterAxisSpacing: 24 });
    modelRealGrid(f);
    const mode = Object.getOwnPropertyDescriptor(f, "layoutMode")!;
    let wrap = "NO_WRAP";
    Object.defineProperty(f, "layoutMode", {
      configurable: true,
      enumerable: true,
      get: () => mode.get!(),
      set: (v: string) => {
        if (v !== "HORIZONTAL") wrap = "NO_WRAP";
        mode.set!(v);
      },
    });
    Object.defineProperty(f, "layoutWrap", {
      configurable: true,
      enumerable: true,
      get: () => wrap,
      set: (v: string) => {
        if (v === "WRAP" && mode.get!() !== "HORIZONTAL") {
          throw new Error("layoutWrap WRAP needs a HORIZONTAL frame");
        }
        wrap = v;
      },
    });
    f.layoutMode = "HORIZONTAL";
    f.layoutWrap = "WRAP";
    place(f, [
      [0, 0],
      [96, 0],
      [192, 0],
      [288, 0],
      [384, 0],
    ]);
    return f;
  }

  it("uses counterAxisSpacing for the row gap and revert restores WRAP", async () => {
    const f = wrapFrame();
    const out = await run("convert_to_grid", { node_id: f.id, columns: 2 });
    expect(out).toMatchObject({ rows: 3, columns: 2 });
    expect([f.gridRowGap, f.gridColumnGap]).toEqual([24, 16]);
    expect(f.layoutWrap).toBe("NO_WRAP");
    const rev = await run("revert", {});
    expect(rev.manual ?? []).toEqual([]);
    expect([f.layoutMode, f.layoutWrap]).toEqual(["HORIZONTAL", "WRAP"]);
  });

  it("a frame that does not wrap keeps itemSpacing as the row gap (counterAxisSpacing reads 0)", async () => {
    const f = wrapFrame();
    f.layoutWrap = "NO_WRAP";
    (f as any).counterAxisSpacing = 0;
    await run("convert_to_grid", { node_id: f.id, columns: 2 });
    expect([f.gridRowGap, f.gridColumnGap]).toEqual([16, 16]);
  });

  it("rollback restores layoutMode and gaps and never writes counts to a non-GRID frame", async () => {
    const f = twoByTwo();
    (f as any).gridRowGap = 4;
    let colGap = 6;
    Object.defineProperty(f, "gridColumnGap", {
      configurable: true,
      enumerable: true,
      get: () => colGap,
      set: (v: number) => {
        if (v !== 6) throw new Error("boom");
        colGap = v;
      },
    });
    const out = await run("convert_to_grid", { node_id: f.id });
    expect(out.error).toBe("unsupported");
    expect(typeof out._hint).toBe("string");
    expect(f.layoutMode).toBe("NONE");
    expect([f.gridRowGap, f.gridColumnGap]).toEqual([4, 6]);
  });
});

describe("audit totals", () => {
  it("reports numeric totals", async () => {
    twoByTwo();
    const inst = m.addNode("INSTANCE");
    inst.appendChild(m.addNode("SLOT", { limitViolations: [] }));
    const g = await run("audit_grid_layouts", { scope: "page" });
    expect(g.total_grids).toBe(0);
    expect(g.total_candidates).toBe(1);
    const s = await run("audit_slots", { scope: "page" });
    expect(s.total_slots).toBe(1);
  });
});

describe("fill_slot errors", () => {
  it("returns not_instance and no_sources", async () => {
    const f = m.addNode("FRAME");
    expect((await run("fill_slot", { instance_id: f.id, source_node_ids: [f.id] })).error).toBe(
      "not_instance"
    );
    const { inst } = instanceWithSlot();
    expect((await run("fill_slot", { instance_id: inst.id, source_node_ids: ["9:9"] })).error).toBe(
      "no_sources"
    );
  });

  it("rejects the instance or its slot as a source", async () => {
    const { inst, slot } = instanceWithSlot();
    for (const id of [inst.id, slot.id]) {
      const out = await run("fill_slot", { instance_id: inst.id, source_node_ids: [id] });
      expect(out.error).toBe("invalid_param");
      expect(out.param).toBe("source_node_ids");
    }
    expect(slot.children ?? []).toHaveLength(0);
  });
});
