import { registerOperation } from "./registry";
import { ALL_EDITORS } from "./support";
import type { OperationContext } from "./context";
import { loadPagesOf, planOver } from "./plan-util";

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

/** Nodes with a fractional x, y, width or height (what round_values changes). */
function hasFractional(node: any): boolean {
  for (const prop of ["x", "y", "width", "height"]) {
    const v = node[prop];
    if (typeof v === "number" && v !== Math.round(v)) return true;
  }
  return false;
}

// --- rename_layers ---
registerOperation({
  manifest: {
    name: "rename_layers",
    editors: ALL_EDITORS,
    kind: "write" as const,
    touches: ["name"] as const,
    description: "Batch rename layers using find/replace, prefix, suffix, or sequential numbering.",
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
    description: "Find and optionally remove all hidden (invisible) layers on the current page.",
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
    returns: "{ hidden: Array<{nodeId, nodeName}>, count, removed, summary }",
  },
  // Only reached with dry_run: false (dry runs are reads, never planned).
  async plan(ctx: OperationContext) {
    await loadPagesOf(ctx.figma, ctx.nodes);
    const hidden = ctx.nodes.filter((n) => !n.visible);
    return planOver(ctx, hidden, "Remove", "hidden layers");
  },
  async execute(ctx: OperationContext) {
    const { nodes, params, MAX_RESULTS, figma } = ctx;
    const dryRun = params.dry_run !== false;

    const hidden: Array<{ nodeId: string; nodeName: string }> = [];

    for (const node of nodes) {
      if (!node.visible) {
        hidden.push({ nodeId: node.id, nodeName: node.name });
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
      summary: dryRun
        ? `Found ${hidden.length} hidden layers (dry run — not removed).`
        : `Removed ${hidden.length} hidden layers.`,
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
      "Round all fractional x, y, width, height values to whole pixels for pixel-perfect designs.",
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
    returns: "{ fractional: Array<{nodeId, nodeName, property, before, after}>, count, summary }",
  },
  // Only reached with dry_run: false (dry runs are reads, never planned).
  async plan(ctx: OperationContext) {
    await loadPagesOf(ctx.figma, ctx.nodes);
    const fractional = ctx.nodes.filter(hasFractional);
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

    for (const node of nodes) {
      for (const prop of ["x", "y"] as const) {
        if (prop in node) {
          const val = (node as any)[prop];
          if (typeof val === "number" && val !== Math.round(val)) {
            fractional.push({
              nodeId: node.id,
              nodeName: node.name,
              property: prop,
              before: val,
              after: Math.round(val),
            });
            if (!dryRun) {
              if (ctx.journal) ctx.journal.before(node, prop);
              (node as any)[prop] = Math.round(val);
            }
          }
        }
      }

      if ("width" in node && "height" in node) {
        const w = (node as any).width;
        const h = (node as any).height;
        if (typeof w === "number" && w !== Math.round(w)) {
          fractional.push({
            nodeId: node.id,
            nodeName: node.name,
            property: "width",
            before: w,
            after: Math.round(w),
          });
        }
        if (typeof h === "number" && h !== Math.round(h)) {
          fractional.push({
            nodeId: node.id,
            nodeName: node.name,
            property: "height",
            before: h,
            after: Math.round(h),
          });
        }
        if (!dryRun && (w !== Math.round(w) || h !== Math.round(h))) {
          if (ctx.journal) {
            ctx.journal.before(node, "width");
            ctx.journal.before(node, "height");
          }
          (node as any).resize(Math.round(w), Math.round(h));
        }
      }
    }

    if (!dryRun) figma.commitUndo();

    return {
      fractional: fractional.slice(0, MAX_RESULTS),
      count: fractional.length,
      summary: dryRun
        ? `Found ${fractional.length} fractional values (dry run).`
        : `Rounded ${fractional.length} values to whole pixels.`,
    };
  },
});
