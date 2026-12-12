// Plan 4 operations: grid layouts and component slots.
import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { withHint } from "@pluginos/shared";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";
import { planOver } from "./plan-util";
import { unsupported } from "./support";

const TOL = 1;

interface GridShape {
  rows: number;
  columns: number;
  rowGap: number;
  columnGap: number;
  /** Children in reading order (rows top to bottom, then left to right). */
  ordered: any[];
}

/** Group sorted values into clusters whose members sit within TOL of the cluster's first value. */
function clusters(values: number[]): number[][] {
  const sorted = values.slice().sort((a, b) => a - b);
  const out: number[][] = [];
  for (const v of sorted) {
    const last = out.length > 0 ? out[out.length - 1] : null;
    if (last && v - last[0] <= TOL) last.push(v);
    else out.push([v]);
  }
  return out;
}

function clusterIndex(groups: number[][], v: number): number {
  for (let i = 0; i < groups.length; i++) {
    if (v - groups[i][0] <= TOL && v >= groups[i][0] - TOL) return i;
  }
  return -1;
}

/**
 * The grid a frame's direct children form: at least 4 children on at least 2
 * distinct row tops and 2 distinct column lefts (1 px tolerance), every row
 * with the same count. Null when the children do not form one.
 */
function deriveGrid(children: readonly any[]): GridShape | null {
  if (children.length < 4) return null;
  const rowGroups = clusters(children.map((c) => c.y));
  const colGroups = clusters(children.map((c) => c.x));
  if (rowGroups.length < 2 || colGroups.length < 2) return null;
  const rows: any[][] = rowGroups.map(() => []);
  for (const c of children) rows[clusterIndex(rowGroups, c.y)].push(c);
  const count = rows[0].length;
  for (const r of rows) {
    if (r.length !== count) return null;
  }
  if (count !== colGroups.length) return null;
  const ordered: any[] = [];
  for (const r of rows) {
    r.sort((a, b) => a.x - b.x);
    for (const c of r) ordered.push(c);
  }
  const first = rows[0];
  const second = rows[1];
  const rowBottom = Math.max.apply(
    null,
    first.map((c) => c.y + c.height)
  );
  const rowGap = Math.max(0, Math.round(second[0].y - rowBottom));
  const columnGap = Math.max(0, Math.round(first[1].x - (first[0].x + first[0].width)));
  return { rows: rows.length, columns: count, rowGap, columnGap, ordered };
}

function isGridCandidateContainer(node: any): boolean {
  if (!node || !("children" in node) || !Array.isArray(node.children)) return false;
  if (node.type !== "FRAME" && node.type !== "COMPONENT" && node.type !== "INSTANCE") return false;
  return node.layoutMode === "NONE" || node.layoutWrap === "WRAP";
}

const SCAN_PARAMS = {
  scope: { type: "string", required: false, description: "'selection' (default) or 'page'" },
  node_ids: {
    type: "string[]",
    required: false,
    description: "Explicit node ids to act on; takes precedence over scope.",
  },
  confirm: {
    type: "boolean",
    required: false,
    description:
      "Set to true to proceed when page scan exceeds 500 nodes. Required when scope is 'page' on large pages.",
  },
  start: START_PARAM,
} as const;

// --- audit_grid_layouts ---
registerOperation({
  manifest: {
    name: "audit_grid_layouts",
    kind: "read" as const,
    description:
      "List grid auto-layout frames and frames whose children already sit in a grid (conversion candidates). Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "layout" as const,
    defaultScope: "selection",
    params: SCAN_PARAMS,
    returns:
      "{ grids: Array<{nodeId, nodeName, rows, columns, row_gap, column_gap}>, candidates: Array<{nodeId, nodeName, rows, columns}>, total_grids, total_candidates, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    const grids: Array<Record<string, unknown>> = [];
    const candidates: Array<Record<string, unknown>> = [];
    const scan = await budgetedScan(
      ctx.nodes,
      (node: any) => {
        if (node.layoutMode === "GRID") {
          grids.push({
            nodeId: node.id,
            nodeName: node.name,
            rows: node.gridRowCount,
            columns: node.gridColumnCount,
            row_gap: node.gridRowGap,
            column_gap: node.gridColumnGap,
          });
        } else if (isGridCandidateContainer(node)) {
          const shape = deriveGrid(node.children);
          if (shape) {
            candidates.push({
              nodeId: node.id,
              nodeName: node.name,
              rows: shape.rows,
              columns: shape.columns,
            });
          }
        }
      },
      scanOptions(ctx)
    );
    const result = {
      grids: grids.slice(0, ctx.MAX_RESULTS),
      candidates: candidates.slice(0, ctx.MAX_RESULTS),
      total_grids: grids.length,
      total_candidates: candidates.length,
      summary: `Scanned ${scan.scanned} of ${ctx.nodes.length} nodes. Found ${grids.length} grid frames and ${candidates.length} frames that could become grids.`,
      ...partialFields(scan),
    };
    return withHint(result, undefined, candidates.length > 0 ? ["convert_to_grid"] : undefined);
  },
});

// --- convert_to_grid ---
const CONVERT_TOUCHES = [
  "layoutMode",
  "layoutWrap",
  "gridRowCount",
  "gridColumnCount",
  "gridRowGap",
  "gridColumnGap",
] as const;

registerOperation({
  manifest: {
    name: "convert_to_grid",
    kind: "write" as const,
    touches: CONVERT_TOUCHES,
    description:
      "Turn a frame into a grid auto-layout. Columns and rows come from the params or from where the children sit; a frame whose children do not form a grid is left alone.",
    category: "layout" as const,
    params: {
      node_id: { type: "string", required: true, description: "Frame to convert" },
      columns: { type: "number", required: false, description: "Column count (default: derived)" },
      rows: { type: "number", required: false, description: "Row count (default: derived)" },
      gap: {
        type: "number",
        required: false,
        description: "Row and column gap in px (default: derived from the children)",
      },
    },
    returns: "{ nodeId, rows, columns } or { error: 'not_grid_like' | 'unsupported', _hint }",
  },
  async execute(ctx: OperationContext) {
    const { params, figma } = ctx;
    const node: any = await figma.getNodeByIdAsync(params.node_id as string);
    if (!node || !Array.isArray(node.children) || !("layoutMode" in node)) {
      return {
        error: "not_found",
        _hint: "node_id must be a frame; check the id with run_operation overview.",
      };
    }
    if (!("gridRowCount" in node) || !("gridColumnCount" in node)) {
      return unsupported("grid auto-layout is not available on this frame");
    }
    if (node.layoutMode === "GRID") {
      return { error: "already_grid", _hint: "This frame already uses a grid layout." };
    }
    const children: any[] = node.children;
    const derived = deriveGrid(children);
    let columns = typeof params.columns === "number" ? Math.floor(params.columns) : 0;
    let rows = typeof params.rows === "number" ? Math.floor(params.rows) : 0;
    if (columns < 1 && rows < 1) {
      if (!derived) {
        return {
          error: "not_grid_like",
          _hint:
            "The children do not form a grid (need 4+ children on 2+ rows and 2+ columns with equal row counts). Pass columns and/or rows to force it.",
        };
      }
      columns = derived.columns;
      rows = derived.rows;
    } else if (columns < 1) {
      columns = Math.ceil(children.length / rows);
    } else if (rows < 1) {
      rows = Math.ceil(children.length / columns);
    }
    // A wrapping frame keeps its row gap in counterAxisSpacing. Any other frame
    // reads 0 there (live Figma), so only a WRAP frame uses it.
    const counterGap =
      node.layoutWrap === "WRAP" && typeof node.counterAxisSpacing === "number"
        ? node.counterAxisSpacing
        : undefined;
    let rowGap = derived
      ? derived.rowGap
      : counterGap !== undefined
        ? counterGap
        : Number(node.itemSpacing) || 0;
    let columnGap = derived ? derived.columnGap : Number(node.itemSpacing) || 0;
    if (typeof params.gap === "number") {
      rowGap = params.gap;
      columnGap = params.gap;
    }
    const journal = ctx.journal;
    const props = ["gridRowCount", "gridColumnCount", "gridRowGap", "gridColumnGap"];
    const prior: Record<string, unknown> = { layoutMode: node.layoutMode };
    // Leaving HORIZONTAL drops WRAP and the GRID round trip does not bring it
    // back. Only WRAP is recorded: NO_WRAP is what any other frame reads anyway.
    const hasWrap = "layoutWrap" in node && node.layoutWrap === "WRAP";
    if (hasWrap) prior.layoutWrap = node.layoutWrap;
    // Journal every prop before layoutMode flips: the flip can reset the grid props.
    if (journal) {
      journal.before(node, "layoutMode");
      if (hasWrap) journal.before(node, "layoutWrap");
      for (const p of props) journal.before(node, p as any);
    }
    for (const p of props) prior[p] = node[p];
    try {
      node.layoutMode = "GRID";
      node.gridRowCount = rows;
      node.gridColumnCount = columns;
      node.gridRowGap = rowGap;
      node.gridColumnGap = columnGap;
    } catch (err) {
      // Best effort, one prop at a time. layoutMode first; counts exist only on
      // a GRID frame (writing them elsewhere throws), and the frame was not GRID.
      const restore = (p: string) => {
        try {
          node[p] = prior[p];
        } catch {
          // the frame keeps whatever the failed write left
        }
      };
      restore("layoutMode");
      if (hasWrap) restore("layoutWrap");
      restore("gridRowGap");
      restore("gridColumnGap");
      return unsupported(
        "this frame cannot become a grid (" +
          (err instanceof Error ? err.message : String(err)) +
          ")"
      );
    }
    // Grid cells fill in child order: put the children in reading order, after the grid writes took.
    if (derived && derived.ordered.some((c, i) => c !== children[i])) {
      ctx.journal?.untracked?.(node, "child order");
      derived.ordered.forEach((c, i) => node.insertChild(i, c));
    }
    figma.commitUndo();
    return { nodeId: node.id, rows, columns };
  },
});

// --- audit_slots ---
function owningComponentName(node: any): string | undefined {
  let p = node.parent;
  while (p) {
    if (p.type === "INSTANCE" || p.type === "COMPONENT") return p.name;
    p = p.parent;
  }
  return undefined;
}

registerOperation({
  manifest: {
    name: "audit_slots",
    kind: "read" as const,
    description:
      "List component slots with their child counts and limit violations (below minimum, above maximum, non-preferred content). Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "components" as const,
    defaultScope: "selection",
    params: SCAN_PARAMS,
    returns:
      "{ slots: Array<{nodeId, nodeName, component?, children, violations}>, with_violations, total_slots, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    const slots: Array<Record<string, unknown>> = [];
    let withViolations = 0;
    const scan = await budgetedScan(
      ctx.nodes,
      (node: any) => {
        if (node.type !== "SLOT") return;
        const violations: string[] = Array.isArray(node.limitViolations)
          ? node.limitViolations.slice()
          : [];
        if (violations.length > 0) withViolations++;
        slots.push({
          nodeId: node.id,
          nodeName: node.name,
          component: owningComponentName(node),
          children: Array.isArray(node.children) ? node.children.length : 0,
          violations,
        });
      },
      scanOptions(ctx)
    );
    const result = {
      slots: slots.slice(0, ctx.MAX_RESULTS),
      with_violations: withViolations,
      total_slots: slots.length,
      summary: `Scanned ${scan.scanned} of ${ctx.nodes.length} nodes. Found ${slots.length} slots, ${withViolations} with limit violations.`,
      ...partialFields(scan),
    };
    return withHint(result, undefined, withViolations > 0 ? ["fill_slot"] : undefined);
  },
});

// --- fill_slot ---
async function resolveSources(ctx: OperationContext): Promise<any[]> {
  const ids = ctx.params.source_node_ids;
  const out: any[] = [];
  if (!Array.isArray(ids)) return out;
  for (const id of ids) {
    const n: any = typeof id === "string" ? await ctx.figma.getNodeByIdAsync(id) : null;
    if (n && n.type !== "DOCUMENT" && n.type !== "PAGE" && typeof n.clone === "function") {
      out.push(n);
    }
  }
  return out;
}

function findSlot(instance: any, name: unknown): any | null {
  const slots: any[] = instance.findAll((n: any) => n.type === "SLOT");
  if (typeof name === "string" && name !== "") {
    for (const s of slots) if (s.name === name) return s;
    return null;
  }
  return slots.length > 0 ? slots[0] : null;
}

registerOperation({
  manifest: {
    name: "fill_slot",
    kind: "write" as const,
    touches: ["create"] as const,
    description:
      "Copy nodes into a slot of a component instance. Clones each source node and appends it to the slot; the sources stay where they are.",
    category: "components" as const,
    params: {
      instance_id: { type: "string", required: true, description: "Instance that has the slot" },
      slot_name: {
        type: "string",
        required: false,
        description: "Slot layer name (default: the first slot)",
      },
      source_node_ids: {
        type: "string[]",
        required: true,
        description: "Nodes to clone into the slot",
      },
    },
    returns: "{ slot, added, violations? } or { error: 'no_slot' | 'unsupported', _hint }",
  },
  async plan(ctx: OperationContext) {
    return planOver(ctx, await resolveSources(ctx), "Add", "clones to a slot");
  },
  async execute(ctx: OperationContext) {
    const { params, figma } = ctx;
    const instance: any = await figma.getNodeByIdAsync(params.instance_id as string);
    if (!instance || instance.type !== "INSTANCE") {
      return {
        error: "not_instance",
        _hint:
          "instance_id must be a component instance; check the id with run_operation overview.",
      };
    }
    if (typeof instance.findAll !== "function") {
      return unsupported("slots cannot be searched on this instance");
    }
    const slot = findSlot(instance, params.slot_name);
    if (!slot) {
      return {
        error: "no_slot",
        _hint:
          typeof params.slot_name === "string" && params.slot_name !== ""
            ? `No slot named "${params.slot_name}" in this instance. Run audit_slots to list its slots.`
            : "This instance has no slots. Run audit_slots to list slots.",
      };
    }
    const sources = await resolveSources(ctx);
    if (sources.length === 0) {
      return {
        error: "no_sources",
        _hint: "None of source_node_ids resolved to a cloneable node.",
      };
    }
    for (const src of sources) {
      if (src.id === instance.id || src.id === slot.id) {
        return {
          error: "invalid_param",
          param: "source_node_ids",
          reason: "a source cannot be the instance or its slot",
          _hint: "Pass nodes outside the target instance in source_node_ids.",
        };
      }
    }
    let added = 0;
    for (const src of sources) {
      const clone = src.clone();
      ctx.journal?.created(clone.id, clone);
      slot.appendChild(clone);
      added++;
    }
    figma.commitUndo();
    const violations: string[] = Array.isArray(slot.limitViolations) ? slot.limitViolations : [];
    const result: Record<string, unknown> = { slot: slot.name, added };
    if (violations.length > 0) result.violations = violations.slice();
    return result;
  },
});
