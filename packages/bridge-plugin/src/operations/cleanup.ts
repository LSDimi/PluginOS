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

/** Whether any of `props` on `node` holds a fractional number. */
function hasFractional(
  node: any,
  props: readonly string[] = ["x", "y", "width", "height"]
): boolean {
  for (const prop of props) {
    const v = node[prop];
    if (typeof v === "number" && v !== Math.round(v)) return true;
  }
  return false;
}

/**
 * What round_values changes on a node. Inside an instance Figma refuses x/y
 * (relative-transform is not overridable) but allows resize(), so only
 * width/height count there.
 */
function roundable(node: any): boolean {
  return insideInstance(node) ? hasFractional(node, ["width", "height"]) : hasFractional(node);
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
      "Round all fractional x, y, width, height values to whole pixels for pixel-perfect designs. Given a selection or node_ids it rounds the targets and every layer inside them; inside an instance only width and height are rounded (Figma does not allow moving those layers), and layers with a fractional x or y there are listed in skipped.",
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
      "{ fractional: Array<{nodeId, nodeName, property, before, after}>, count, skipped?: Array<{nodeId, nodeName, reason}>, summary }",
  },
  // Only reached with dry_run: false (dry runs are reads, never planned).
  async plan(ctx: OperationContext) {
    await loadPagesOf(ctx.figma, ctx.nodes);
    const fractional = ctx.nodes.filter(roundable);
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

    for (const node of nodes) {
      const inInstance = insideInstance(node);
      if (inInstance && hasFractional(node, ["x", "y"])) skipped.push(skippedInInstance(node));
      for (const prop of inInstance ? [] : (["x", "y"] as const)) {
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
      ...(skipped.length > 0 ? { skipped: skipped.slice(0, MAX_RESULTS) } : {}),
      summary:
        (dryRun
          ? `Found ${fractional.length} fractional values (dry run).`
          : `Rounded ${fractional.length} values to whole pixels.`) +
        (skipped.length > 0
          ? ` Left x/y of ${skipped.length} layers inside instances unrounded.`
          : ""),
    };
  },
});
