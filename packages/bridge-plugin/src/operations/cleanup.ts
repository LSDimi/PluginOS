import { registerOperation } from "./registry";
import { ALL_EDITORS } from "./support";
import type { OperationContext } from "./context";
import {
  insideInstance,
  loadPagesOf,
  planOver,
  skippedInInstance,
  type SkippedLayer,
} from "./plan-util";

/** The name rename_layers gives a node (find/replace, then prefix, then suffix). */
function renamedName(name: string, params: Record<string, unknown>): string {
  let newName = name;
  if (params.find && params.replace !== undefined) {
    const regex = new RegExp(params.find as string, "g");
    newName = newName.replace(regex, params.replace as string);
  }
  if (params.prefix) newName = (params.prefix as string) + newName;
  if (params.suffix) newName = newName + (params.suffix as string);
  return newName;
}

/** A fractional number. */
function fractionalNumber(v: unknown): v is number {
  return typeof v === "number" && v !== Math.round(v);
}

/** True when auto-layout positions `node` (a non-absolute child of an auto-layout frame). */
function layoutPositioned(node: any): boolean {
  const p = node.parent;
  return !!p && !!p.layoutMode && p.layoutMode !== "NONE" && node.layoutPositioning !== "ABSOLUTE";
}

/**
 * Whether `node`'s size on one axis is set by hand. Hug and fill sizes come
 * from auto-layout, auto-resizing text sizes itself; resize() would pin them.
 */
function fixedSize(node: any, axis: "width" | "height"): boolean {
  const sizing = axis === "width" ? node.layoutSizingHorizontal : node.layoutSizingVertical;
  if (sizing !== undefined && sizing !== "FIXED") return false;
  const auto = node.textAutoResize;
  if (auto === "WIDTH_AND_HEIGHT") return false;
  if (auto === "HEIGHT" && axis === "height") return false;
  return true;
}

/**
 * What round_values does with a node's fractional values: `round` lists the
 * props it rounds, `layout` counts those auto-layout or auto-size sets (left
 * alone), `instanceXY` marks fractional x/y inside an instance, which Figma
 * refuses to move (resize() is allowed there).
 */
function roundPlan(node: any): { round: string[]; layout: number; instanceXY: boolean } {
  const round: string[] = [];
  let layout = 0;
  const inInstance = insideInstance(node);
  const xy = ["x", "y"].filter((p) => p in node && fractionalNumber(node[p]));
  // Auto-layout sets these x/y, inside an instance or not: leave them, never skip them.
  const byLayout = layoutPositioned(node);
  const instanceXY = inInstance && !byLayout && xy.length > 0;
  if (byLayout) layout += xy.length;
  else if (!inInstance) round.push(...xy);
  if ("width" in node && "height" in node) {
    for (const axis of ["width", "height"] as const) {
      if (!fractionalNumber(node[axis])) continue;
      if (fixedSize(node, axis)) round.push(axis);
      else layout++;
    }
  }
  return { round, layout, instanceXY };
}

// --- rename_layers ---
registerOperation({
  manifest: {
    name: "rename_layers",
    editors: ALL_EDITORS,
    kind: "write" as const,
    touches: ["name"] as const,
    description:
      "Batch rename layers using find/replace, prefix, suffix, or sequential numbering. Given a selection or node_ids it renames the targets and every layer inside them (layers inside instances included, as overrides).",
    category: "cleanup" as const,
    params: {
      find: {
        type: "string",
        required: false,
        description: "Text to find in layer names",
      },
      replace: {
        type: "string",
        required: false,
        description: "Replacement text",
      },
      prefix: {
        type: "string",
        required: false,
        description: "Prefix to add",
      },
      suffix: {
        type: "string",
        required: false,
        description: "Suffix to add",
      },
      scope: {
        type: "string",
        required: false,
        description: "'page' (default) or 'selection'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
    },
    returns: "{ renamed, summary }",
  },
  async plan(ctx: OperationContext) {
    await loadPagesOf(ctx.figma, ctx.nodes);
    const changing = ctx.nodes.filter((n) => renamedName(n.name, ctx.params) !== n.name);
    return planOver(ctx, changing, "Rename", "layers", (n) => ({
      id: n.id,
      from: n.name,
      to: renamedName(n.name, ctx.params),
    }));
  },
  async execute(ctx: OperationContext) {
    const { nodes, params } = ctx;

    let renamed = 0;

    for (const node of nodes) {
      const newName = renamedName(node.name, params);

      if (newName !== node.name) {
        if (ctx.journal) ctx.journal.before(node, "name");
        node.name = newName;
        renamed++;
      }
    }

    ctx.figma.commitUndo();
    return {
      renamed,
      summary: `Renamed ${renamed} layers.`,
    };
  },
});

// --- remove_hidden ---
registerOperation({
  manifest: {
    name: "remove_hidden",
    kind: "write" as const,
    touches: ["remove"] as const,
    description:
      "Find and optionally remove hidden (invisible) layers: on the current page, or inside a selection or node_ids (a target is removed only if it is itself hidden). Hidden layers inside an instance are reported as skipped (Figma does not allow removing them).",
    category: "cleanup" as const,
    params: {
      dry_run: {
        type: "boolean",
        required: false,
        description: "If true, only report without removing (default: true)",
      },
      scope: {
        type: "string",
        required: false,
        description: "'page' (default) or 'selection'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
    },
    returns:
      "{ hidden: Array<{nodeId, nodeName}>, count, removed, skipped?: Array<{nodeId, nodeName, reason}>, summary }",
  },
  // Only reached with dry_run: false (dry runs are reads, never planned).
  async plan(ctx: OperationContext) {
    await loadPagesOf(ctx.figma, ctx.nodes);
    const hidden = ctx.nodes.filter((n) => !n.visible && !insideInstance(n));
    return planOver(ctx, hidden, "Remove", "hidden layers");
  },
  async execute(ctx: OperationContext) {
    const { nodes, params, MAX_RESULTS, figma } = ctx;
    const dryRun = params.dry_run !== false;

    const hidden: Array<{ nodeId: string; nodeName: string }> = [];
    const skipped: SkippedLayer[] = [];

    for (const node of nodes) {
      if (!node.visible) {
        if (insideInstance(node)) skipped.push(skippedInInstance(node));
        else hidden.push({ nodeId: node.id, nodeName: node.name });
      }
    }

    if (!dryRun) {
      for (const item of [...hidden].reverse()) {
        const node = await figma.getNodeByIdAsync(item.nodeId);
        if (node) {
          if (ctx.journal) ctx.journal.removed(node);
          node.remove();
        }
      }
      figma.commitUndo();
    }

    return {
      hidden: hidden.slice(0, MAX_RESULTS),
      count: hidden.length,
      removed: !dryRun,
      ...(skipped.length > 0 ? { skipped: skipped.slice(0, MAX_RESULTS) } : {}),
      summary:
        (dryRun
          ? `Found ${hidden.length} hidden layers (dry run — not removed).`
          : `Removed ${hidden.length} hidden layers.`) +
        (skipped.length > 0 ? ` Skipped ${skipped.length} inside instances.` : ""),
    };
  },
});

// --- round_values ---
registerOperation({
  manifest: {
    name: "round_values",
    kind: "write" as const,
    touches: ["x", "y", "width", "height"] as const,
    description:
      "Round all fractional x, y, width, height values to whole pixels for pixel-perfect designs. Given a selection or node_ids it rounds the targets and every layer inside them; inside an instance only width and height are rounded (Figma does not allow moving those layers), and layers with a fractional x or y there are listed in skipped. Values auto-layout sets (x/y of its children, hug or fill sizes, auto-resizing text) are left alone and counted in left_to_layout.",
    category: "cleanup" as const,
    params: {
      scope: {
        type: "string",
        required: false,
        description: "'page' (default) or 'selection'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
      dry_run: {
        type: "boolean",
        required: false,
        description: "If true, only report (default: true)",
      },
    },
    returns:
      "{ fractional: Array<{nodeId, nodeName, property, before, after}>, count, skipped?: Array<{nodeId, nodeName, reason}>, left_to_layout?, summary }",
  },
  // Only reached with dry_run: false (dry runs are reads, never planned).
  async plan(ctx: OperationContext) {
    await loadPagesOf(ctx.figma, ctx.nodes);
    const fractional = ctx.nodes.filter((n) => roundPlan(n).round.length > 0);
    return planOver(ctx, fractional, "Round values on", "layers");
  },
  async execute(ctx: OperationContext) {
    const { nodes, params, MAX_RESULTS, figma } = ctx;
    const dryRun = params.dry_run !== false;

    const fractional: Array<{
      nodeId: string;
      nodeName: string;
      property: string;
      before: number;
      after: number;
    }> = [];
    const skipped: SkippedLayer[] = [];

    let leftToLayout = 0;

    for (const node of nodes) {
      const { round, layout, instanceXY } = roundPlan(node);
      leftToLayout += layout;
      if (instanceXY) skipped.push(skippedInInstance(node));
      const n = node as any;
      for (const prop of round) {
        fractional.push({
          nodeId: node.id,
          nodeName: node.name,
          property: prop,
          before: n[prop],
          after: Math.round(n[prop]),
        });
      }
      if (dryRun) continue;
      for (const prop of round.filter((p) => p === "x" || p === "y")) {
        if (ctx.journal) ctx.journal.before(node, prop as "x" | "y");
        n[prop] = Math.round(n[prop]);
      }
      const rw = round.includes("width");
      const rh = round.includes("height");
      if (rw || rh) {
        // resize() pins both axes to FIXED: put back the axis left alone.
        const sizingH = n.layoutSizingHorizontal;
        const sizingV = n.layoutSizingVertical;
        if (ctx.journal) {
          ctx.journal.before(node, "width");
          ctx.journal.before(node, "height");
        }
        n.resize(rw ? Math.round(n.width) : n.width, rh ? Math.round(n.height) : n.height);
        if (!rw && sizingH !== undefined && n.layoutSizingHorizontal !== sizingH)
          n.layoutSizingHorizontal = sizingH;
        if (!rh && sizingV !== undefined && n.layoutSizingVertical !== sizingV)
          n.layoutSizingVertical = sizingV;
      }
    }

    if (!dryRun) figma.commitUndo();

    return {
      fractional: fractional.slice(0, MAX_RESULTS),
      count: fractional.length,
      ...(skipped.length > 0 ? { skipped: skipped.slice(0, MAX_RESULTS) } : {}),
      ...(leftToLayout > 0 ? { left_to_layout: leftToLayout } : {}),
      summary:
        (dryRun
          ? `Found ${fractional.length} fractional values (dry run).`
          : `Rounded ${fractional.length} values to whole pixels.`) +
        (skipped.length > 0
          ? ` Left x/y of ${skipped.length} layers inside instances unrounded.`
          : "") +
        (leftToLayout > 0
          ? ` Left ${leftToLayout} values set by auto-layout or auto-size alone.`
          : ""),
    };
  },
});
