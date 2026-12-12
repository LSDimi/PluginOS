import { describe, it, expect, beforeEach } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import { registerOperation } from "../registry";
import type { OperationContext } from "../context";
import "../index"; // self-register all ops

// `checkpoint: true` on a `journaled: false` write: plan-gated and
// checkpointed like a journaled write, but never journaled.

const SESSION = { id: "s-cp", label: "Claude" };
const env = { isHidden: () => false };

let m: MockFigma;
let ran = 0;
let sawJournal: unknown = "unset";
let seq = 0;

registerOperation({
  manifest: {
    name: "test_checkpointed_write",
    description: "test op",
    category: "custom",
    kind: "write",
    journaled: false,
    checkpoint: true,
    touches: [],
    params: {},
    returns: "{}",
  },
  async plan(ctx: OperationContext) {
    const ids = (ctx.params.node_ids as string[]) ?? [];
    return { nodeIds: ids, pageIds: [], summary: `Touch ${ids.length} nodes.`, sample: [] };
  },
  async execute(ctx: OperationContext) {
    ran++;
    sawJournal = ctx.journal;
    return { ok: true };
  },
});

beforeEach(() => {
  m = installMockFigma();
  ran = 0;
  sawJournal = "unset";
});

function msg(params: Record<string, unknown>) {
  return {
    id: `r${++seq}`,
    type: "run_operation",
    operation: "test_checkpointed_write",
    params,
    session: SESSION,
  };
}

function nodes(n: number): MockNode[] {
  return Array.from({ length: n }, () => m.addNode("RECTANGLE"));
}

function journalKeys(): string[] {
  return Array.from(m.rootData.keys()).filter((k) => k.startsWith("pluginos/journal/"));
}

describe("checkpoint: true with journaled: false", () => {
  it("a plan over 26 nodes returns _plan and changes nothing", async () => {
    const ids = nodes(26).map((n) => n.id);
    const out = await dispatchRunOperation(msg({ node_ids: ids }), env);
    expect(out.success).toBe(true);
    expect((out as any).result._plan.nodeIds).toHaveLength(26);
    expect(ran).toBe(0);
    expect(m.checkpoints).toHaveLength(0);
  });

  it("applying the plan re-plans, takes a checkpoint and runs", async () => {
    const ids = nodes(26).map((n) => n.id);
    const first = await dispatchRunOperation(msg({ node_ids: ids }), env);
    const plan = (first as any).result._plan;
    const apply = await dispatchRunOperation(
      msg({
        node_ids: ids,
        _apply: { fingerprint: plan.fingerprint, nodeFingerprints: plan.nodeFingerprints },
      }),
      env
    );
    expect(apply.success).toBe(true);
    expect(ran).toBe(1);
    expect(m.checkpoints).toHaveLength(1);
  });

  it("1 node runs, takes a checkpoint, and records no journal entry", async () => {
    const ids = nodes(1).map((n) => n.id);
    const out = await dispatchRunOperation(msg({ node_ids: ids }), env);
    expect(out.success).toBe(true);
    expect((out as any).result._plan).toBeUndefined();
    expect((out as any).result.journal_entry).toBeUndefined();
    expect(ran).toBe(1);
    expect(sawJournal).toBeUndefined();
    expect(m.checkpoints).toHaveLength(1);
    expect(journalKeys()).toEqual([]);
  });
});
