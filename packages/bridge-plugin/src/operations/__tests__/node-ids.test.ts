import { describe, it, expect, beforeEach } from "vitest";
import { createOperationContextAsync, withEmptyPageHint } from "../context";
import { listOperations } from "../index";

const nodes: Record<string, { id: string; name: string }> = {
  "1:2": { id: "1:2", name: "A" },
  "1:3": { id: "1:3", name: "B" },
};

beforeEach(() => {
  (globalThis as any).figma = {
    root: { name: "My file" },
    currentPage: { selection: [{ id: "sel" }], findAll: () => [{ id: "p1" }, { id: "p2" }] },
    getNodeByIdAsync: async (id: string) => nodes[id] ?? null,
  };
});

describe("node_ids", () => {
  it("resolves exactly those nodes, even when scope is given", async () => {
    const ctx = await createOperationContextAsync({ node_ids: ["1:2", "1:3"], scope: "page" });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:2", "1:3"]);
    expect(ctx.missing).toEqual([]);
  });

  it("lists unknown ids in ctx.missing", async () => {
    const ctx = await createOperationContextAsync({ node_ids: ["1:2", "9:9"] });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:2"]);
    expect(ctx.missing).toEqual(["9:9"]);
  });

  it("carries the session through", async () => {
    const ctx = await createOperationContextAsync({}, "page", {
      session: { id: "s1", label: "Claude" },
    });
    expect(ctx.session).toEqual({ id: "s1", label: "Claude" });
    expect(ctx.missing).toEqual([]);
  });

  it("explicit empty selection guards with the file name", async () => {
    (globalThis as any).figma.currentPage.selection = [];
    const ctx = await createOperationContextAsync({ scope: "selection" });
    expect(ctx.guard).toEqual({
      error: "Nothing selected in My file",
      _hint: 'pass scope: "page" or node_ids',
    });
  });

  it("every manifest with a scope param also declares node_ids", () => {
    const withScope = listOperations().filter((m) => "scope" in m.params);
    expect(withScope.length).toBeGreaterThan(0);
    for (const m of withScope) expect(m.params.node_ids, m.name).toBeDefined();
  });

  it("all-missing node_ids: no misleading 'wrong page' hint", async () => {
    const ctx = await createOperationContextAsync({ node_ids: ["9:9"], scope: "page" });
    expect(ctx.nodes).toHaveLength(0);
    expect(ctx.missing).toEqual(["9:9"]);
    const info = {
      usedPageScope: true,
      nodeCount: ctx.nodes.length,
      missingCount: ctx.missing.length,
    };
    expect(withEmptyPageHint({ ok: true }, info)).toEqual({ ok: true });
    expect(withEmptyPageHint({ ok: true }, { ...info, missingCount: 0 })).toHaveProperty("_hint");
  });
});
