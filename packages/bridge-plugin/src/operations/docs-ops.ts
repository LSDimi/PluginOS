// Plan 4 operations: annotations and spacing specs.
import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { withHint } from "@pluginos/shared";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";
import { pageOf } from "./plan-util";

const FORMAT_PARAM = {
  type: "string",
  required: false,
  description: "'json' (default) or 'markdown' (adds a markdown field)",
} as const;

const MAX_GAPS_PER_SPEC = 50;

// --- export_annotations ---
registerOperation({
  manifest: {
    name: "export_annotations",
    kind: "read" as const,
    description:
      "Export the annotations on nodes: label, category and pinned property types. Defaults to selection; pass scope: 'page' to scan the whole page. format 'markdown' adds a ready-to-paste document.",
    category: "annotations" as const,
    defaultScope: "selection",
    params: {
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
      format: FORMAT_PARAM,
    },
    returns:
      "{ annotations: Array<{nodeId, nodeName, label, category?, properties}>, total, markdown?, summary, partial?, scanned?, total_nodes?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    const categories: Record<string, string> = {};
    const api: any = (ctx.figma as any).annotations;
    if (api && typeof api.getAnnotationCategoriesAsync === "function") {
      const list: any[] = await api.getAnnotationCategoriesAsync();
      for (const c of list) categories[c.id] = c.label;
    }
    const items: Array<{
      nodeId: string;
      nodeName: string;
      label: string;
      category?: string;
      properties: string[];
    }> = [];
    const scan = await budgetedScan(
      ctx.nodes,
      (node: any) => {
        const list = node.annotations;
        if (!Array.isArray(list) || list.length === 0) return;
        for (const a of list) {
          const item: (typeof items)[number] = {
            nodeId: node.id,
            nodeName: node.name,
            label:
              a.label !== undefined
                ? a.label
                : a.labelMarkdown !== undefined
                  ? a.labelMarkdown
                  : "",
            properties: Array.isArray(a.properties) ? a.properties.map((p: any) => p.type) : [],
          };
          if (a.categoryId !== undefined) {
            const name = categories[a.categoryId];
            if (name !== undefined) item.category = name;
          }
          items.push(item);
        }
      },
      scanOptions(ctx)
    );
    const result: Record<string, unknown> = {
      annotations: items.slice(0, ctx.MAX_RESULTS),
      total: items.length,
      summary: `Scanned ${scan.scanned} of ${ctx.nodes.length} nodes. Found ${items.length} annotations.`,
    };
    if (ctx.params.format === "markdown") {
      const lines = ["# Annotations", ""];
      for (const it of items.slice(0, ctx.MAX_RESULTS)) {
        const cat = it.category ? " [" + it.category + "]" : "";
        const props = it.properties.length > 0 ? " (pinned: " + it.properties.join(", ") + ")" : "";
        lines.push("- **" + it.nodeName + "** (" + it.nodeId + ")" + cat + ": " + it.label + props);
      }
      result.markdown = lines.join("\n");
    }
    return withHint({ ...result, ...partialFields(scan) });
  },
});

// --- generate_spacing_specs ---
interface Gap {
  between: [string, string];
  axis: "horizontal" | "vertical";
  px: number;
}

function gapsAlong(children: any[], axis: "horizontal" | "vertical", sameLine = false): Gap[] {
  const pos = axis === "horizontal" ? "x" : "y";
  const size = axis === "horizontal" ? "width" : "height";
  const sorted = children.slice().sort((a, b) => a[pos] - b[pos]);
  const gaps: Gap[] = [];
  const cp = axis === "horizontal" ? "y" : "x";
  const cs = axis === "horizontal" ? "height" : "width";
  for (let i = 0; i < sorted.length; i++) {
    const prev = sorted[i];
    // Auto layout: the next child in order. Otherwise: the nearest later child on the same row/column.
    for (let j = i + 1; j < (sameLine ? sorted.length : Math.min(sorted.length, i + 2)); j++) {
      const next = sorted[j];
      if (sameLine && (prev[cp] >= next[cp] + next[cs] || next[cp] >= prev[cp] + prev[cs]))
        continue;
      const px = Math.round((next[pos] - (prev[pos] + prev[size])) * 100) / 100;
      if (sameLine && px <= 0) continue;
      if (px > 0) gaps.push({ between: [prev.id, next.id], axis, px });
      break;
    }
  }
  return gaps;
}

function measurementCount(node: any): number {
  const page: any = pageOf(node);
  if (!page || typeof page.getMeasurementsForNode !== "function") return 0;
  try {
    const list = page.getMeasurementsForNode(node);
    return Array.isArray(list) ? list.length : 0;
  } catch {
    return 0;
  }
}

registerOperation({
  manifest: {
    name: "generate_spacing_specs",
    kind: "read" as const,
    description:
      "Read the spacing of frames: auto-layout padding and item spacing, the measured gaps between neighbouring children, and how many measurements already exist. Writes nothing (creating measurements needs Dev Mode). Defaults to selection.",
    category: "annotations" as const,
    defaultScope: "selection",
    params: {
      scope: { type: "string", required: false, description: "'selection' (default) or 'page'" },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
      format: FORMAT_PARAM,
    },
    returns:
      "{ specs: Array<{nodeId, nodeName, padding?, item_spacing?, gaps: Array<{between, axis, px}>, measurements}>, total, markdown?, summary, _hint? (when truncated) }",
  },
  async execute(ctx: OperationContext) {
    const specs: Array<Record<string, unknown>> = [];
    let total = 0;
    for (const node of ctx.nodes as readonly any[]) {
      if (
        (node.type !== "FRAME" && node.type !== "COMPONENT" && node.type !== "INSTANCE") ||
        !Array.isArray(node.children)
      ) {
        continue;
      }
      total++;
      if (specs.length >= ctx.MAX_RESULTS) continue;
      const kids: any[] = node.children.filter(
        (c: any) => c.visible !== false && c.layoutPositioning !== "ABSOLUTE"
      );
      const spec: Record<string, unknown> = { nodeId: node.id, nodeName: node.name };
      let gaps: Gap[];
      if (node.layoutMode === "HORIZONTAL" || node.layoutMode === "VERTICAL") {
        spec.padding = {
          top: node.paddingTop,
          right: node.paddingRight,
          bottom: node.paddingBottom,
          left: node.paddingLeft,
        };
        spec.item_spacing = node.itemSpacing;
        gaps = gapsAlong(kids, node.layoutMode === "HORIZONTAL" ? "horizontal" : "vertical");
      } else {
        gaps = gapsAlong(kids, "horizontal", true).concat(gapsAlong(kids, "vertical", true));
      }
      spec.gaps = gaps.slice(0, MAX_GAPS_PER_SPEC);
      spec.measurements = measurementCount(node);
      specs.push(spec);
    }
    const result: Record<string, unknown> = {
      specs,
      total,
      summary: `Read spacing for ${specs.length} of ${total} frames.`,
    };
    if (total > specs.length) {
      result._hint = `Showing ${specs.length} of ${total} frames; narrow the scope with node_ids.`;
    }
    if (ctx.params.format === "markdown") {
      const lines = ["# Spacing specs", ""];
      for (const s of specs as any[]) {
        lines.push("## " + s.nodeName + " (" + s.nodeId + ")");
        if (s.padding) {
          const p = s.padding;
          lines.push(
            "- Padding: top " +
              p.top +
              ", right " +
              p.right +
              ", bottom " +
              p.bottom +
              ", left " +
              p.left
          );
        }
        if (s.item_spacing !== undefined) lines.push("- Item spacing: " + s.item_spacing + " px");
        for (const g of s.gaps as Gap[]) {
          lines.push(
            "- Gap " + g.axis + " " + g.between[0] + " to " + g.between[1] + ": " + g.px + " px"
          );
        }
        lines.push("- Existing measurements: " + s.measurements, "");
      }
      result.markdown = lines.join("\n");
    }
    return result;
  },
});
