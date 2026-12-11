import { describe, it, expect, beforeEach } from "vitest";
import { installMockFigma, type MockFigma, type MockNode } from "./helpers/mock-figma";
import { dispatchRunOperation } from "../dispatch";
import "../operations"; // self-register all ops

// Plan-then-apply (Task 8): a write over more than 25 nodes or more than one
// page returns a plan and changes nothing; the apply re-plans, checks the
// fingerprint and only then writes (with a forced checkpoint).

const SESSION = { id: "s-plan", label: "Claude" };

let m: MockFigma;
let seq = 0;

beforeEach(() => {
  m = installMockFigma();
});

function msg(operation: string, params: Record<string, unknown>) {
  return { id: `r${++seq}`, type: "run_operation", operation, params, session: SESSION };
}

const env = { isHidden: () => false };

function frames(n: number): MockNode[] {
  return Array.from({ length: n }, (_, i) => m.addNode("FRAME", { name: `Layer ${i}` }));
}

function renameParams(nodes: MockNode[]) {
  return { node_ids: nodes.map((n) => n.id), prefix: "x-" };
}

describe("planning gate (Ruling 31)", () => {
  it("a message without session (an old daemon) is not planned: it writes as before", async () => {
    const nodes = frames(30);
    const out = await dispatchRunOperation(
      { id: "old", type: "run_operation", operation: "rename_layers", params: renameParams(nodes) },
      env
    );
    expect(out.success).toBe(true);
    expect((out as any).result._plan).toBeUndefined();
    expect(nodes.every((n) => n.name.startsWith("x-"))).toBe(true);
  });
});

describe("plan-then-apply (rename_layers)", () => {
  it("30 nodes: the first call returns _plan and renames nothing", async () => {
    const nodes = frames(30);
    const out = await dispatchRunOperation(msg("rename_layers", renameParams(nodes)), env);
    expect(out.success).toBe(true);
    const plan = (out.result as any)._plan;
    expect(plan).toBeDefined();
    expect(plan.nodeIds).toHaveLength(30);
    expect(plan.pageIds).toEqual([m.page.id]);
    expect(plan.sample.length).toBeLessThanOrEqual(5);
    expect(typeof plan.fingerprint).toBe("string");
    expect(typeof plan.summary).toBe("string");
    expect(nodes.every((n, i) => n.name === `Layer ${i}`)).toBe(true);
    // The plan phase never checkpoints or journals.
    expect(m.checkpoints).toHaveLength(0);
    expect(Array.from(m.rootData.keys()).filter((k) => k.startsWith("pluginos/journal/"))).toEqual(
      []
    );
  });

  it("the apply with the matching fingerprint renames all 30, with a forced checkpoint", async () => {
    const nodes = frames(30);
    const first = await dispatchRunOperation(msg("rename_layers", renameParams(nodes)), env);
    const plan = (first.result as any)._plan;
    const apply = await dispatchRunOperation(
      msg("rename_layers", {
        ...renameParams(nodes),
        _apply: { fingerprint: plan.fingerprint, nodeFingerprints: plan.nodeFingerprints },
      }),
      env
    );
    expect(apply.success).toBe(true);
    expect((apply.result as any)._plan).toBeUndefined();
    expect((apply.result as any).renamed).toBe(30);
    expect(nodes.every((n, i) => n.name === `x-Layer ${i}`)).toBe(true);
    expect((apply.result as any).journal_entry).toBeDefined();
    expect(m.checkpoints).toHaveLength(1);

    // A second bulk apply in the same session checkpoints again (forced).
    const again = await dispatchRunOperation(msg("rename_layers", renameParams(nodes)), env);
    const plan2 = (again.result as any)._plan;
    await dispatchRunOperation(
      msg("rename_layers", { ...renameParams(nodes), _apply: { fingerprint: plan2.fingerprint } }),
      env
    );
    expect(m.checkpoints).toHaveLength(2);
  });

  it("a node changed after planning: the apply returns PLAN_STALE and renames none", async () => {
    const nodes = frames(30);
    const first = await dispatchRunOperation(msg("rename_layers", renameParams(nodes)), env);
    const plan = (first.result as any)._plan;
    nodes[7].name = "Edited by a human";
    const apply = await dispatchRunOperation(
      msg("rename_layers", {
        ...renameParams(nodes),
        _apply: { fingerprint: plan.fingerprint, nodeFingerprints: plan.nodeFingerprints },
      }),
      env
    );
    expect(apply.success).toBe(false);
    expect(apply.error).toMatch(
      new RegExp(`^PLAN_STALE: 1 nodes differ from the plan \\(e\\.g\\. ${nodes[7].id}\\)`)
    );
    expect(nodes.filter((n) => n.name.startsWith("x-"))).toHaveLength(0);
    expect(nodes[7].name).toBe("Edited by a human");
    expect(m.checkpoints).toHaveLength(0);
  });

  it("a node edited while the checkpoint saves: PLAN_STALE, nothing applied", async () => {
    const nodes = frames(30);
    const first = await dispatchRunOperation(msg("rename_layers", renameParams(nodes)), env);
    const plan = (first.result as any)._plan;
    const save = m.figma.saveVersionHistoryAsync;
    m.figma.saveVersionHistoryAsync = async (title: string) => {
      nodes[3].name = "Edited during the save";
      return save(title);
    };
    const apply = await dispatchRunOperation(
      msg("rename_layers", {
        ...renameParams(nodes),
        _apply: { fingerprint: plan.fingerprint, nodeFingerprints: plan.nodeFingerprints },
      }),
      env
    );
    expect(apply.success).toBe(false);
    expect(apply.error).toMatch(
      new RegExp(`^PLAN_STALE: 1 nodes differ from the plan \\(e\\.g\\. ${nodes[3].id}\\)`)
    );
    expect(nodes.filter((n) => n.name.startsWith("x-"))).toHaveLength(0);
    expect(nodes[3].name).toBe("Edited during the save");
    expect(Array.from(m.rootData.keys()).filter((k) => k.startsWith("pluginos/journal/"))).toEqual(
      []
    );
  });

  it("10 nodes on one page apply at once with no _plan", async () => {
    const nodes = frames(10);
    const out = await dispatchRunOperation(msg("rename_layers", renameParams(nodes)), env);
    expect(out.success).toBe(true);
    expect((out.result as any)._plan).toBeUndefined();
    expect((out.result as any).renamed).toBe(10);
    expect(nodes.every((n) => n.name.startsWith("x-"))).toBe(true);
  });

  it("3 nodes on 2 pages return _plan", async () => {
    const other = m.addPage("Page 2");
    const nodes = frames(3);
    nodes[2].parent = other;
    let loaded = 0;
    other.loadAsync = async () => {
      loaded++;
    };
    const out = await dispatchRunOperation(msg("rename_layers", renameParams(nodes)), env);
    const plan = (out.result as any)._plan;
    expect(plan).toBeDefined();
    expect(plan.nodeIds).toHaveLength(3);
    expect(plan.pageIds.sort()).toEqual([m.page.id, other.id].sort());
    expect(loaded).toBeGreaterThan(0);
    expect(nodes.every((n) => !n.name.startsWith("x-"))).toBe(true);
  });
});

describe("plan gate and dry runs", () => {
  it("remove_hidden dry run (default) keeps reporting without a plan", async () => {
    const nodes = frames(30);
    for (const n of nodes) n.visible = false;
    const out = await dispatchRunOperation(msg("remove_hidden", { scope: "page" }), env);
    expect((out.result as any)._plan).toBeUndefined();
    expect((out.result as any).count).toBe(30);
    expect(nodes.every((n) => !n.removed)).toBe(true);
  });

  it("remove_hidden dry_run:false over 30 nodes goes through the plan gate", async () => {
    const nodes = frames(30);
    for (const n of nodes) n.visible = false;
    const out = await dispatchRunOperation(
      msg("remove_hidden", { scope: "page", dry_run: false }),
      env
    );
    const plan = (out.result as any)._plan;
    expect(plan.nodeIds).toHaveLength(30);
    expect(nodes.every((n) => !n.removed)).toBe(true);
    const apply = await dispatchRunOperation(
      msg("remove_hidden", {
        scope: "page",
        dry_run: false,
        _apply: { fingerprint: plan.fingerprint },
      }),
      env
    );
    expect(apply.success).toBe(true);
    expect(nodes.every((n) => n.removed)).toBe(true);
  });

  it("ops without plan() (checkpoint) are never planned", async () => {
    frames(30);
    const out = await dispatchRunOperation(msg("checkpoint", {}), env);
    expect((out.result as any)?._plan).toBeUndefined();
  });
});
