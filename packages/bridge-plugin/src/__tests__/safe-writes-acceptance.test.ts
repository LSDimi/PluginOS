import { describe, it, expect, beforeEach } from "vitest";
import { installMockFigma, type MockFigma } from "./helpers/mock-figma";
import { dispatchRunOperation } from "../dispatch";
import { runExecute } from "../sandbox/execute";
import { NO_SESSION } from "../operations/context";
import { addNoCheckpointNote, ensureCheckpoint } from "../journal/checkpoint";
import "../operations/index"; // self-register all ops

// Spec acceptance tests 7 and 8 plus the checkpoint pass-through the Task 6
// review deferred. code.ts cannot be imported (it calls showUI), so
// `handleExecute` below mirrors its `type === "execute"` branch exactly and
// runs it against the shared mock figma. The daemon half (the same messages
// through a real bridge and MCP server) is
// packages/mcp-server/src/__tests__/safe-writes.integration.test.ts (Ruling 3).

const S = { id: "s1", label: "Claude A" };
const env = { isHidden: () => false };

let m: MockFigma;
let seq = 0;

beforeEach(() => {
  m = installMockFigma();
});

async function handleExecute(code: string, extra: Record<string, unknown> = {}) {
  const msg: any = { id: `e${++seq}`, type: "execute", code, timeout: 2000, session: S, ...extra };
  const run = eval(`(async function(figma) {\n${msg.code}\n})`);
  const readOnly = msg.readOnly === true;
  const checkpoint = readOnly
    ? null
    : await ensureCheckpoint(msg.session ?? NO_SESSION, "execute_figma", {
        enabled: msg.checkpoints !== false,
        force: false,
      });
  try {
    const out = await runExecute(
      (globalThis as any).figma,
      { run, timeout: msg.timeout, readOnly, session: msg.session },
      { checkpoint }
    );
    const meta: Record<string, string> = { ...out.meta };
    if (!readOnly && msg.checkpoints !== false && !checkpoint) {
      meta._note = addNoCheckpointNote(meta._note);
    }
    return { success: true as const, result: out.value, meta };
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : String(err) };
  }
}

async function runOp(operation: string, params: Record<string, unknown> = {}) {
  const out = await dispatchRunOperation(
    { id: `r${++seq}`, type: "run_operation", operation, params, session: S },
    env
  );
  if (!out.success) throw new Error(out.error);
  return out.result as any;
}

describe("acceptance 7: focus guard", () => {
  it("execute_figma calling figma.setCurrentPageAsync fails with PLUGINOS_FOCUS_GUARD", async () => {
    const other = m.addPage("Other");
    // The shared mock omits it; the guard must trip before it would run.
    let reached = false;
    m.figma.setCurrentPageAsync = async () => {
      reached = true;
    };
    const out = await handleExecute(
      `const p = await figma.getNodeByIdAsync(${JSON.stringify(other.id)}); await figma.setCurrentPageAsync(p); return 1;`
    );
    expect(out.success).toBe(false);
    expect(String((out as any).error)).toMatch(/^PLUGINOS_FOCUS_GUARD/);
    expect(reached).toBe(false);
  });
});

describe("acceptance 8: revert skips a node a human changed", () => {
  it("write, human edit on one node, revert: that node is skipped, the others restored", async () => {
    const nodes = [10, 20, 30].map((x) => m.addNode("RECTANGLE", { x }));
    const ids = JSON.stringify(nodes.map((n) => n.id));
    const w = await handleExecute(
      `for (const id of ${ids}) { const n = await figma.getNodeByIdAsync(id); n.x = n.x + 100; } return "done";`
    );
    expect(w.success).toBe(true);
    expect(nodes.map((n) => n.x)).toEqual([110, 120, 130]);

    nodes[1].x = 999; // the human

    const out = await runOp("revert");
    expect(out.skipped).toEqual([{ id: nodes[1].id, reason: "changed by someone since" }]);
    expect(out.restored).toBe(2);
    expect(nodes.map((n) => n.x)).toEqual([10, 999, 30]);
  });
});

describe("checkpoint pass-through", () => {
  it("a write takes the automatic checkpoint and the journal entry carries its name", async () => {
    const n = m.addNode("RECTANGLE", { x: 1 });
    const w = await handleExecute(
      `(await figma.getNodeByIdAsync(${JSON.stringify(n.id)})).x = 5; return 1;`
    );
    expect(w.success).toBe(true);
    const title = "PluginOS · Claude A · execute_figma";
    expect(m.checkpoints.map((c) => c.title)).toEqual([title]);
    const journal = await runOp("journal");
    expect(JSON.stringify(journal)).toContain(title);
  });

  it("a readOnly execute takes no checkpoint and journals nothing", async () => {
    const n = m.addNode("RECTANGLE", { x: 1 });
    const r = await handleExecute(
      `return (await figma.getNodeByIdAsync(${JSON.stringify(n.id)})).x;`,
      { readOnly: true }
    );
    expect(r.success).toBe(true);
    expect((r as any).result).toBe(1);
    expect(m.checkpoints).toHaveLength(0);
    expect(Array.from(m.rootData.keys()).filter((k) => k.startsWith("pluginos/journal/"))).toEqual(
      []
    );
  });

  it("a readOnly execute that writes throws PLUGINOS_READ_ONLY", async () => {
    const n = m.addNode("RECTANGLE", { x: 1 });
    const r = await handleExecute(
      `(await figma.getNodeByIdAsync(${JSON.stringify(n.id)})).x = 9; return 1;`,
      { readOnly: true }
    );
    expect(r.success).toBe(false);
    expect(String((r as any).error)).toMatch(/^PLUGINOS_READ_ONLY/);
    expect(n.x).toBe(1);
  });
});
