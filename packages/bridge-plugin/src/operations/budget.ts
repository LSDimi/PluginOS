import { SCAN_BUDGET_MS, SCAN_CHECK_INTERVAL } from "./context";
import type { OperationContext } from "./context";

export interface ScanResult {
  scanned: number;
  total: number;
  partial: boolean;
  nextOffset: number | null;
  cancelled: boolean;
  /** Milliseconds spent in this call (additive; used for the hint). */
  elapsedMs?: number;
}

export interface ScanOptions {
  startIndex?: number;
  budgetMs?: number;
  /** Nodes between budget/cancel checks (default SCAN_CHECK_INTERVAL). */
  checkInterval?: number;
  ctx: Pick<OperationContext, "progress" | "isCancelled" | "figma">;
  now?: () => number;
}

/**
 * Run `perNode` over `nodes` from `startIndex`, stopping at a check point when
 * the time budget is spent or the request was cancelled. Every check point also
 * reports progress and yields to Figma via an awaited API call (never
 * setTimeout: hidden tabs clamp timers to ~1 s).
 */
export async function budgetedScan<T extends SceneNode>(
  nodes: readonly T[],
  perNode: (n: T, i: number) => void | Promise<void>,
  opts: ScanOptions
): Promise<ScanResult> {
  const now = opts.now ?? (() => Date.now());
  const budgetMs = opts.budgetMs ?? SCAN_BUDGET_MS;
  const interval = Math.max(1, opts.checkInterval ?? SCAN_CHECK_INTERVAL);
  const total = nodes.length;
  const start = Math.max(0, Math.min(opts.startIndex ?? 0, total));
  const t0 = now();
  const { ctx } = opts;

  for (let i = start; i < total; i++) {
    if (i > start && i % interval === 0) {
      const elapsedMs = now() - t0;
      const cancelled = ctx.isCancelled?.() === true;
      if (cancelled || elapsedMs >= budgetMs) {
        return { scanned: i, total, partial: true, nextOffset: i, cancelled, elapsedMs };
      }
      ctx.progress?.(i, total, "scanning");
      const f = ctx.figma;
      if (f && typeof f.getNodeByIdAsync === "function" && f.root) {
        await f.getNodeByIdAsync(f.root.id);
      }
    }
    await perNode(nodes[i], i);
  }
  return {
    scanned: total,
    total,
    partial: false,
    nextOffset: null,
    cancelled: false,
    elapsedMs: now() - t0,
  };
}

/**
 * Additive result fields for a stopped scan; `{}` when the scan finished.
 * `unit` names what was scanned; only a node scan gets the scope advice.
 */
export function partialFields(
  r: ScanResult,
  unit: "nodes" | "pages" = "nodes"
):
  | { partial: true; scanned: number; total: number; next_offset: number | null; _hint: string }
  | Record<string, never> {
  if (!r.partial) return {};
  const next = r.nextOffset;
  const narrow = unit === "nodes" ? ", or narrow with scope:'selection' or node_id" : "";
  const _hint = r.cancelled
    ? `Cancelled at ${r.scanned}/${r.total} ${unit}. Re-run with start: ${next} to continue.`
    : `Scan stopped at ${r.scanned}/${r.total} ${unit} after ${((r.elapsedMs ?? 0) / 1000).toFixed(1)}s. Re-run with start: ${next} to continue${narrow}.`;
  return { partial: true, scanned: r.scanned, total: r.total, next_offset: next, _hint };
}

/** Scan options derived from an op's params (`start`, test-only `scan_budget_ms`). */
export function scanOptions(ctx: OperationContext): ScanOptions {
  const start = Number(ctx.params.start);
  const budget = ctx.params.scan_budget_ms;
  return {
    ctx,
    startIndex: Number.isFinite(start) && start > 0 ? Math.floor(start) : 0,
    budgetMs:
      typeof budget === "number" && Number.isFinite(budget)
        ? Math.min(Math.max(budget, 0), SCAN_BUDGET_MS)
        : undefined,
  };
}

/** Manifest param definition shared by every guarded op. */
export const START_PARAM = {
  type: "number",
  required: false,
  description:
    "Resume a partial scan at this node index (from next_offset). In a resumed result, finding counts cover only this call's nodes; scanned and next_offset are positions in the whole page.",
} as const;
