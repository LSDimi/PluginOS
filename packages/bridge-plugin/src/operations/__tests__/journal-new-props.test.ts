import { describe, it, expect, beforeEach, vi } from "vitest";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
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
    before: { variableWidthPoints: [{ position: 0, width: 1 }] },
    after: { variableWidthPoints: [{ position: 0, width: 3 }] },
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
    touches: CHANGES.map((c) => c.prop).concat(["effectStyleId"]),
    params: {},
    returns: "{}",
  },
  async execute(ctx: OperationContext) {
    const node: any = ctx.nodes[0];
    const prop = ctx.params.prop as string;
    ctx.journal?.before(node, prop as JournaledProp);
    if (prop === "effectStyleId") await node.setEffectStyleIdAsync(ctx.params.value);
    else node[prop] = ctx.params.value;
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
    expect(fingerprintProps(props)).toEqual(props);
  });
});
