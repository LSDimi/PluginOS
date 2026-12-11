import { describe, it, expect, vi, afterEach } from "vitest";
import { budgetedScan, partialFields, scanOptions } from "../budget";
import { SCAN_BUDGET_MS, SCAN_CHECK_INTERVAL } from "../context";
import { getOperation } from "../index";

function makeCtx(opts: { cancelAfterChecks?: number } = {}) {
  let checks = 0;
  const figma = {
    root: { id: "0:0" },
    getNodeByIdAsync: vi.fn(async () => null),
    mixed: Symbol("mixed"),
  };
  return {
    figma: figma as any,
    progress: vi.fn(),
    isCancelled: vi.fn(() => {
      checks++;
      return opts.cancelAfterChecks !== undefined && checks > opts.cancelAfterChecks;
    }),
  };
}
const nodes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i) }) as any);

afterEach(() => vi.restoreAllMocks());

describe("budgetedScan", () => {
  it("exposes the constants", () => {
    expect(SCAN_BUDGET_MS).toBe(22000);
    expect(SCAN_CHECK_INTERVAL).toBe(2000);
  });

  it("stops at the budget on a multiple of the check interval", async () => {
    let t = 0;
    const seen: number[] = [];
    const r = await budgetedScan(
      nodes(6000),
      (_n, i) => {
        seen.push(i);
        t += 10; // 10 ms per node
      },
      { ctx: makeCtx(), budgetMs: 30000, now: () => t }
    );
    expect(r.partial).toBe(true);
    expect(r.nextOffset! % 2000).toBe(0);
    expect(r.nextOffset).toBe(4000);
    expect(r.scanned).toBe(4000);
    expect(seen.length).toBe(4000);
  });

  it("resume scans the remaining nodes only", async () => {
    const t = 0;
    const calls: number[] = [];
    const ns = nodes(5000);
    const run = (startIndex: number) =>
      budgetedScan(ns, (_n, i) => void calls.push(i), {
        ctx: makeCtx(),
        startIndex,
        budgetMs: 0,
        now: () => t,
      });
    const r1 = await run(0);
    const r2 = await run(r1.nextOffset!);
    const r3 = await run(r2.nextOffset!);
    expect(r3.partial).toBe(false);
    expect(r3.nextOffset).toBeNull();
    expect(calls.length).toBe(5000);
    expect(new Set(calls).size).toBe(5000);
  });

  it("stops at the next check once cancelled", async () => {
    const r = await budgetedScan(nodes(7000), () => {}, {
      ctx: makeCtx({ cancelAfterChecks: 1 }),
      budgetMs: 1e9,
    });
    expect(r.cancelled).toBe(true);
    expect(r.partial).toBe(true);
    expect(r.nextOffset).toBe(4000);
  });

  it("yields via getNodeByIdAsync, never setTimeout", async () => {
    const st = vi.spyOn(globalThis, "setTimeout");
    const ctx = makeCtx();
    await budgetedScan(nodes(4500), () => {}, { ctx, budgetMs: 1e9 });
    expect(ctx.figma.getNodeByIdAsync).toHaveBeenCalledTimes(2);
    expect(ctx.figma.getNodeByIdAsync).toHaveBeenCalledWith("0:0");
    expect(st).not.toHaveBeenCalled();
  });

  it("calls progress once per interval", async () => {
    const ctx = makeCtx();
    await budgetedScan(nodes(4500), () => {}, { ctx, budgetMs: 1e9 });
    expect(ctx.progress.mock.calls).toEqual([
      [2000, 4500, "scanning"],
      [4000, 4500, "scanning"],
    ]);
  });

  it("honours a custom checkInterval", async () => {
    const ctx = makeCtx();
    const r = await budgetedScan(nodes(5), () => {}, { ctx, budgetMs: 0, checkInterval: 1 });
    expect(r.nextOffset).toBe(1);
  });

  it("tolerates a minimal ctx (no progress/isCancelled/root)", async () => {
    const r = await budgetedScan(nodes(3000), () => {}, { ctx: { figma: {} } as any });
    expect(r.partial).toBe(false);
  });
});

describe("scanOptions budget clamp", () => {
  it("scan_budget_ms: 1e9 still stops at SCAN_BUDGET_MS", async () => {
    const opts = scanOptions({ params: { scan_budget_ms: 1e9 }, ...makeCtx() } as any);
    expect(opts.budgetMs).toBe(SCAN_BUDGET_MS);
    let t = 0;
    const r = await budgetedScan(
      nodes(6000),
      () => {
        t += 10;
      },
      { ...opts, now: () => t }
    );
    expect(r.partial).toBe(true);
    expect(r.nextOffset).toBe(4000);
  });
  it("NaN, Infinity and negatives cannot disable or break the budget", () => {
    const b = (v: number) => scanOptions({ params: { scan_budget_ms: v } } as any).budgetMs;
    expect(b(NaN)).toBeUndefined();
    expect(b(Infinity)).toBeUndefined();
    expect(b(-5)).toBe(0);
  });
  it("lower values are kept", () => {
    expect(scanOptions({ params: { scan_budget_ms: 5 } } as any).budgetMs).toBe(5);
  });
});

describe("partialFields", () => {
  it("is empty for a finished scan", () => {
    expect(
      partialFields({ scanned: 5, total: 5, partial: false, nextOffset: null, cancelled: false })
    ).toEqual({});
  });
  it("builds the budget hint verbatim", () => {
    expect(
      partialFields({
        scanned: 2000,
        total: 6000,
        partial: true,
        nextOffset: 2000,
        cancelled: false,
        elapsedMs: 22100,
      })
    ).toEqual({
      partial: true,
      scanned: 2000,
      total: 6000,
      next_offset: 2000,
      _hint:
        "Scan stopped at 2000/6000 nodes after 22.1s. Re-run with start: 2000 to continue, or narrow with scope:'selection' or node_id.",
    });
  });
  it("builds the cancelled hint", () => {
    const f: any = partialFields({
      scanned: 4000,
      total: 6000,
      partial: true,
      nextOffset: 4000,
      cancelled: true,
    });
    expect(f._hint).toBe("Cancelled at 4000/6000 nodes. Re-run with start: 4000 to continue.");
  });
});

describe("guarded ops partial shape", () => {
  const frames = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `n${i}`,
      name: i % 2 ? "Button" : "Frame 1",
      type: "FRAME",
      width: 10,
      height: 10,
      fills: [{ type: "SOLID", visible: true, color: { r: 1, g: 0, b: 0 } }],
      strokes: [],
      effects: [],
      children: [],
      layoutMode: "NONE",
    })) as any[];
  const run = (op: string, n: number, params: Record<string, unknown>) => {
    const figma = {
      mixed: Symbol("m"),
      root: { id: "0:0", name: "f" },
      getNodeByIdAsync: async () => null,
    } as any;
    (globalThis as any).figma = figma;
    return getOperation(op)!.execute({
      nodes: frames(n),
      params,
      MAX_RESULTS: 200,
      figma,
      progress: () => {},
      isCancelled: () => false,
    } as any) as Promise<any>;
  };

  it("lint_styles: partial at 2000/6000, then continues from start", async () => {
    const r = await run("lint_styles", 6000, { scan_budget_ms: 0 });
    expect(r).toMatchObject({
      partial: true,
      scanned: 2000,
      total: 6000,
      next_offset: 2000,
    });
    expect(r._hint).toMatch(
      /^Scan stopped at 2000\/6000 nodes after \d+\.\ds\. Re-run with start: 2000 to continue, or narrow with scope:'selection' or node_id\.$/
    );
    const r2 = await run("lint_styles", 6000, { scan_budget_ms: 0, start: 2000 });
    expect(r2).toMatchObject({ partial: true, scanned: 4000, next_offset: 4000 });
    const r3 = await run("lint_styles", 6000, { start: 4000 });
    expect(r3.partial).toBeUndefined();
    expect(r3.total_nodes).toBe(6000);
  });

  it.each([
    ["lint_detached"],
    ["lint_naming"],
    ["check_contrast"],
    ["check_touch_targets"],
    ["audit_spacing"],
    ["find_non_style_colors"],
    ["validate_ds_compliance"],
  ])("%s returns additive partial fields", async (op) => {
    const r = await run(op, 3000, { scan_budget_ms: 0 });
    expect(r).toMatchObject({ partial: true, scanned: 2000, total: 3000, next_offset: 2000 });
    expect(r._hint).toContain("start: 2000");
  });

  it("audit_text_styles and analyze_overrides scan their filtered lists", async () => {
    const figma = { mixed: Symbol("m"), root: { id: "0:0" }, getNodeByIdAsync: async () => null };
    (globalThis as any).figma = figma;
    const texts = Array.from({ length: 3000 }, (_, i) => ({
      id: `t${i}`,
      type: "TEXT",
      fontName: { family: "Inter", style: "Regular" },
      fontSize: 12,
      lineHeight: { unit: "AUTO" },
    })) as any[];
    const r1: any = await getOperation("audit_text_styles")!.execute({
      nodes: texts,
      params: { scan_budget_ms: 0 },
      MAX_RESULTS: 200,
      figma,
    } as any);
    expect(r1).toMatchObject({ partial: true, scanned: 2000, total: 3000 });
    const insts = Array.from({ length: 3000 }, (_, i) => ({
      id: `i${i}`,
      name: "I",
      type: "INSTANCE",
      overrides: [],
    })) as any[];
    const r2: any = await getOperation("analyze_overrides")!.execute({
      nodes: insts,
      params: { scan_budget_ms: 0 },
      MAX_RESULTS: 200,
      figma,
    } as any);
    expect(r2).toMatchObject({ partial: true, scanned: 2000, total: 3000 });
  });
});
