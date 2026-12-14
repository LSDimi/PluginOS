// Plan 4 operations: draw (strokes, effects, repeat, patterns, text on a path).
import { withHint } from "@pluginos/shared";
import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";
import { loadPagesOf, nodesFromIds, planOver } from "./plan-util";
import { hasApi, unsupported, writableVariableWidth } from "./support";

const SCAN_PARAMS = {
  scope: {
    type: "string" as const,
    required: false,
    description: "'selection' (default) or 'page'",
  },
  node_ids: {
    type: "string[]" as const,
    required: false,
    description: "Explicit node ids to act on; takes precedence over scope.",
  },
  confirm: {
    type: "boolean" as const,
    required: false,
    description:
      "Set to true to proceed when page scan exceeds 500 nodes. Required when scope is 'page' on large pages.",
  },
  start: START_PARAM,
};

function invalidParam(param: string, reason: string) {
  return {
    error: "invalid_param" as const,
    param,
    reason,
    _hint: "Fix `" + param + "`: " + reason,
  };
}

// --- audit_strokes ---
type StrokeKind = "basic" | "dynamic" | "stretch" | "scatter";

function strokeKind(node: any): StrokeKind {
  const c = node.complexStrokeProperties;
  if (!c) return "basic";
  if (c.type === "DYNAMIC") return "dynamic";
  if (c.type === "BRUSH") return c.brushType === "SCATTER" ? "scatter" : "stretch";
  return "basic";
}

registerOperation({
  manifest: {
    name: "audit_strokes",
    kind: "read" as const,
    description:
      "Classify stroked layers as basic, dynamic, stretch brush or scatter brush, and flag variable-width strokes. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "draw" as const,
    defaultScope: "selection",
    params: SCAN_PARAMS,
    returns:
      "{ total_nodes, strokes: Array<{nodeId, nodeName, type, variable_width, weight}>, counts: {basic, dynamic, stretch, scatter, variable_width}, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    const { nodes, MAX_RESULTS } = ctx;
    const strokes: Array<{
      nodeId: string;
      nodeName: string;
      type: StrokeKind;
      variable_width: boolean;
      weight: number | null;
    }> = [];
    const counts = { basic: 0, dynamic: 0, stretch: 0, scatter: 0, variable_width: 0 };

    const scan = await budgetedScan(
      nodes,
      (node: any) => {
        if (!Array.isArray(node.strokes) || node.strokes.length === 0) return;
        const type = strokeKind(node);
        const vw = node.variableWidthStrokeProperties;
        const variable = !!vw && vw.widthProfile !== "UNIFORM";
        counts[type]++;
        if (variable) counts.variable_width++;
        strokes.push({
          nodeId: node.id,
          nodeName: node.name,
          type,
          variable_width: variable,
          weight: typeof node.strokeWeight === "number" ? node.strokeWeight : null,
        });
      },
      scanOptions(ctx)
    );

    const result = {
      total_nodes: nodes.length,
      strokes: strokes.slice(0, MAX_RESULTS),
      total_strokes: strokes.length,
      counts,
      summary: `Scanned ${scan.scanned} of ${nodes.length} nodes. ${strokes.length} stroked: ${counts.basic} basic, ${counts.dynamic} dynamic, ${counts.stretch} stretch, ${counts.scatter} scatter; ${counts.variable_width} variable-width.`,
      ...partialFields(scan),
    };
    return withHint(result, undefined, ["apply_stroke_style"]);
  },
});

// --- audit_effects ---
const EFFECT_COST: Record<string, number> = {
  BACKGROUND_BLUR: 3,
  SHADER: 3,
  LAYER_BLUR: 2,
  NOISE: 2,
  TEXTURE: 2,
};
const HEAVY_COST = 4;

function effectCost(effects: any[]): number {
  let cost = 0;
  let shadow = false;
  for (const e of effects) {
    if (e.type === "DROP_SHADOW" || e.type === "INNER_SHADOW") {
      shadow = true;
      continue;
    }
    cost += EFFECT_COST[e.type] || 0;
    if ((e.type === "LAYER_BLUR" || e.type === "BACKGROUND_BLUR") && e.blurType === "PROGRESSIVE") {
      cost += 1;
    }
  }
  return cost + (shadow ? 1 : 0);
}

registerOperation({
  manifest: {
    name: "audit_effects",
    kind: "read" as const,
    description:
      "Estimate the rendering cost of effects (blurs, shaders, noise, texture, shadows) per layer, list heavy layers and layers with effects but no effect style. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "draw" as const,
    defaultScope: "selection",
    params: SCAN_PARAMS,
    returns:
      "{ total_nodes, counts_by_type, heavy: Array<{nodeId, nodeName, types, cost}>, unstyled: Array<{nodeId, nodeName}>, unstyled_count, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    const { nodes, MAX_RESULTS } = ctx;
    const counts: Record<string, number> = {};
    const heavy: Array<{ nodeId: string; nodeName: string; types: string[]; cost: number }> = [];
    const unstyled: Array<{ nodeId: string; nodeName: string }> = [];

    const scan = await budgetedScan(
      nodes,
      (node: any) => {
        if (!Array.isArray(node.effects)) return;
        const effects = node.effects.filter((e: any) => e.visible !== false);
        if (effects.length === 0) return;
        const types: string[] = [];
        for (const e of effects) {
          counts[e.type] = (counts[e.type] || 0) + 1;
          if (types.indexOf(e.type) === -1) types.push(e.type);
        }
        const cost = effectCost(effects);
        if (cost >= HEAVY_COST) {
          heavy.push({ nodeId: node.id, nodeName: node.name, types, cost });
        }
        if (!node.effectStyleId) unstyled.push({ nodeId: node.id, nodeName: node.name });
      },
      scanOptions(ctx)
    );

    heavy.sort((a, b) => b.cost - a.cost);
    const result = {
      total_nodes: nodes.length,
      counts_by_type: counts,
      heavy: heavy.slice(0, MAX_RESULTS),
      unstyled: unstyled.slice(0, MAX_RESULTS),
      unstyled_count: unstyled.length,
      summary: `Scanned ${scan.scanned} of ${nodes.length} nodes. ${heavy.length} heavy (cost >= ${HEAVY_COST}); ${unstyled.length} with effects but no effect style.`,
      ...partialFields(scan),
    };
    return withHint(result, undefined, ["normalize_effects"]);
  },
});

// --- apply_stroke_style ---
const STRETCH_BRUSHES = [
  "HEIST",
  "BLOCKBUSTER",
  "GRINDHOUSE",
  "BIOPIC",
  "SPAGHETTI_WESTERN",
  "SLASHER",
  "HARDBOILED",
  "VERITE",
  "EPIC",
  "SCREWBALL",
  "ROM_COM",
  "NOIR",
  "PROPAGANDA",
  "MELODRAMA",
  "NEW_WAVE",
];
const SCATTER_BRUSHES = [
  "BUBBLEGUM",
  "WITCH_HOUSE",
  "SHOEGAZE",
  "HONKY_TONK",
  "SCREAMO",
  "DRONE",
  "DOO_WOP",
  "SPOKEN_WORD",
  "VAPORWAVE",
  "OI",
];
const STROKE_PRESETS = ["basic", "taper", "taper_both", "brush_stretch", "brush_scatter"];

registerOperation({
  manifest: {
    name: "apply_stroke_style",
    kind: "write" as const,
    touches: ["complexStrokeProperties", "variableWidthStrokeProperties"] as const,
    description:
      "Apply a stroke preset (basic, taper, taper_both, brush_stretch, brush_scatter) to layers by id.",
    category: "draw" as const,
    params: {
      node_ids: { type: "string[]", required: true, description: "Node ids to update" },
      preset: {
        type: "string",
        required: true,
        description: "'basic' | 'taper' | 'taper_both' | 'brush_stretch' | 'brush_scatter'",
      },
      brush_name: {
        type: "string",
        required: false,
        description: "Brush for the brush presets (default: the first available)",
      },
    },
    returns: "{ updated, skipped: Array<{node_id, reason}>, preset, brush? }",
  },
  async plan(ctx: OperationContext) {
    const targets = nodesFromIds(ctx).filter((n) => "complexStrokeProperties" in n);
    return planOver(ctx, targets, "Apply a stroke style to", "layers");
  },
  async execute(ctx: OperationContext) {
    const { params, figma, journal } = ctx;
    const preset = params.preset as string;
    if (STROKE_PRESETS.indexOf(preset) === -1) {
      return invalidParam("preset", "expected one of " + STROKE_PRESETS.join(", "));
    }
    const isBrush = preset === "brush_stretch" || preset === "brush_scatter";
    let brush: string | undefined;
    if (isBrush) {
      const stretch = preset === "brush_stretch";
      const names = stretch ? STRETCH_BRUSHES : SCATTER_BRUSHES;
      brush = typeof params.brush_name === "string" ? params.brush_name.toUpperCase() : names[0];
      if (names.indexOf(brush) === -1) {
        return invalidParam("brush_name", "expected one of " + names.join(", "));
      }
      if (!hasApi(figma, "loadBrushesAsync")) {
        return unsupported("figma.loadBrushesAsync is not available");
      }
      await figma.loadBrushesAsync(stretch ? "STRETCH" : "SCATTER");
    }

    let updated = 0;
    const skipped: Array<{ node_id: string; reason: string }> = [];
    for (const node of ctx.nodes as any[]) {
      if (!("complexStrokeProperties" in node)) {
        skipped.push({ node_id: node.id, reason: "node has no complex stroke properties" });
        continue;
      }
      const origComplex = node.complexStrokeProperties;
      const origVariable = node.variableWidthStrokeProperties;
      try {
        journal?.before(node, "complexStrokeProperties");
        journal?.before(node, "variableWidthStrokeProperties");
        // Figma rejects null here; UNIFORM is the reset.
        if (preset === "basic") {
          node.complexStrokeProperties = { type: "BASIC" };
          node.variableWidthStrokeProperties = { widthProfile: "UNIFORM" };
        } else if (preset === "taper" || preset === "taper_both") {
          node.complexStrokeProperties = { type: "BASIC" };
          node.variableWidthStrokeProperties = {
            widthProfile: preset === "taper" ? "TAPER" : "MIRRORED_TAPER",
          };
        } else if (preset === "brush_stretch") {
          node.variableWidthStrokeProperties = { widthProfile: "UNIFORM" };
          node.complexStrokeProperties = {
            type: "BRUSH",
            brushType: "STRETCH",
            brushName: brush,
            direction: "FORWARD",
          };
        } else {
          node.variableWidthStrokeProperties = { widthProfile: "UNIFORM" };
          node.complexStrokeProperties = {
            type: "BRUSH",
            brushType: "SCATTER",
            brushName: brush,
            gap: 1,
            wiggle: 0,
            sizeJitter: 0,
            angularJitter: 0,
            rotation: 0,
          };
        }
        updated++;
      } catch (err) {
        // e.g. variable width on a branching vector network: put the node back.
        try {
          node.complexStrokeProperties = origComplex;
        } catch {
          // best effort; the entry below still names the node
        }
        // A read-back preset carries points Figma will not take back.
        const restoreVariable = writableVariableWidth(origVariable);
        if (restoreVariable) {
          try {
            node.variableWidthStrokeProperties = restoreVariable;
          } catch {
            // best effort; the entry below still names the node
          }
        }
        skipped.push({
          node_id: node.id,
          reason: err instanceof Error ? err.message : "could not apply the stroke style",
        });
      }
    }
    figma.commitUndo();
    const out: {
      updated: number;
      skipped: Array<{ node_id: string; reason: string }>;
      preset: string;
      brush?: string;
    } = {
      updated,
      skipped,
      preset,
    };
    if (brush) out.brush = brush;
    return out;
  },
});

// --- normalize_effects ---
function roundDeep(v: any): any {
  if (typeof v === "number") return Math.round(v * 100) / 100;
  if (Array.isArray(v)) return v.map(roundDeep);
  if (v && typeof v === "object") {
    const out: Record<string, any> = {};
    for (const k of Object.keys(v).sort()) {
      if (k === "boundVariables") continue;
      out[k] = roundDeep(v[k]);
    }
    return out;
  }
  return v;
}

function effectsKey(effects: any): string {
  return JSON.stringify(roundDeep(effects));
}

interface EffectGroup {
  key: string;
  effects: any[];
  nodes: any[];
  styleId?: string;
  styleName: string;
  isNew: boolean;
}

async function effectGroups(ctx: OperationContext): Promise<EffectGroup[]> {
  const prefix = typeof ctx.params.name_prefix === "string" ? ctx.params.name_prefix : "Effect/";
  await loadPagesOf(ctx.figma, ctx.nodes);
  const byKey = new Map<string, EffectGroup>();
  const order: EffectGroup[] = [];
  for (const node of ctx.nodes as any[]) {
    if (!Array.isArray(node.effects) || node.effects.length === 0) continue;
    if (node.effectStyleId) continue;
    const key = effectsKey(node.effects);
    let g = byKey.get(key);
    if (!g) {
      g = { key, effects: node.effects, nodes: [], styleName: "", isNew: true };
      byKey.set(key, g);
      order.push(g);
    }
    g.nodes.push(node);
  }
  const groups = order.filter((g) => g.nodes.length >= 2);
  const local: any[] = hasApi(ctx.figma, "getLocalEffectStylesAsync")
    ? await ctx.figma.getLocalEffectStylesAsync()
    : [];
  const taken = new Set<string>(local.map((s) => s.name));
  let n = 0;
  for (const g of groups) {
    const existing = local.find((s) => effectsKey(s.effects) === g.key);
    if (existing) {
      g.styleId = existing.id;
      g.styleName = existing.name;
      g.isNew = false;
    } else {
      do {
        n++;
      } while (taken.has(prefix + n));
      g.styleName = prefix + n;
      taken.add(g.styleName);
    }
  }
  return groups;
}

function effectsSummary(effects: any[]): string {
  return effects.map((e) => e.type).join(", ");
}

registerOperation({
  manifest: {
    name: "normalize_effects",
    kind: "write" as const,
    touches: ["effectStyleId"] as const,
    description:
      "Group layers with identical effects and no effect style, then bind each group to an existing or new local effect style. A selection or node_ids covers the targets and every layer inside them. Dry run by default (dry_run: false to apply).",
    category: "draw" as const,
    defaultScope: "selection",
    params: {
      scope: {
        type: "string",
        required: false,
        description: "'selection' (default) or 'page'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
      name_prefix: {
        type: "string",
        required: false,
        description: "Prefix for new effect styles (default: 'Effect/')",
      },
      dry_run: {
        type: "boolean",
        required: false,
        description: "If true, only report the groups (default: true)",
      },
    },
    returns:
      "{ groups: Array<{effects_summary, nodes: Array<{nodeId, nodeName}>, style: 'existing:<name>'|'new:<name>'}>, total_groups, bound, dry_run, summary }",
  },
  // Only reached with dry_run: false (dry runs are reads, never planned).
  async plan(ctx: OperationContext) {
    const groups = await effectGroups(ctx);
    const targets: any[] = [];
    for (const g of groups) for (const n of g.nodes) targets.push(n);
    return planOver(ctx, targets, "Bind effect styles on", "layers");
  },
  async execute(ctx: OperationContext) {
    const { figma, journal, MAX_RESULTS } = ctx;
    const dryRun = ctx.params.dry_run !== false;
    const groups = await effectGroups(ctx);
    let bound = 0;

    if (!dryRun) {
      for (const g of groups) {
        if (!g.styleId) {
          const style = figma.createEffectStyle();
          style.name = g.styleName;
          style.effects = g.effects;
          g.styleId = style.id;
          // A style is not a node: the journal cannot record or remove it.
          journal?.untracked?.(g.nodes[0], "created effect style " + g.styleName);
        }
        for (const node of g.nodes) {
          journal?.before(node, "effectStyleId");
          await node.setEffectStyleIdAsync(g.styleId);
          bound++;
        }
      }
      figma.commitUndo();
    }

    return {
      groups: groups.slice(0, MAX_RESULTS).map((g) => ({
        effects_summary: effectsSummary(g.effects),
        nodes: g.nodes.slice(0, MAX_RESULTS).map((n) => ({ nodeId: n.id, nodeName: n.name })),
        style: (g.isNew ? "new:" : "existing:") + g.styleName,
      })),
      total_groups: groups.length,
      bound,
      dry_run: dryRun,
      summary: dryRun
        ? `Found ${groups.length} groups of identical effects (dry run, nothing bound).`
        : `Bound ${bound} layers to ${groups.length} effect styles.`,
    };
  },
});

// --- create_repeat ---
registerOperation({
  manifest: {
    name: "create_repeat",
    kind: "write" as const,
    touches: ["create"] as const,
    description:
      "Wrap layers (same parent) in a repeat group: a linear row/column or a radial ring of copies.",
    category: "draw" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: true,
        description: "Node ids to repeat (same parent)",
      },
      type: { type: "string", required: false, description: "'linear' (default) or 'radial'" },
      count: { type: "number", required: false, description: "Copies, 2-100 (default: 3)" },
      spacing: {
        type: "number",
        required: false,
        description: "Linear spacing in px (default: 16)",
      },
      radius: {
        type: "number",
        required: false,
        description: "Radial distance in px (default: 100)",
      },
    },
    returns: "{ groupId, type, count }",
  },
  async plan(ctx: OperationContext) {
    return planOver(ctx, nodesFromIds(ctx), "Repeat", "layers");
  },
  async execute(ctx: OperationContext) {
    const { params, figma, journal } = ctx;
    const nodes = ctx.nodes as any[];
    const type = (params.type as string) || "linear";
    if (type !== "linear" && type !== "radial") {
      return invalidParam("type", "expected 'linear' or 'radial'");
    }
    const count = params.count === undefined ? 3 : (params.count as number);
    if (typeof count !== "number" || !(count >= 2 && count <= 100) || count !== Math.floor(count)) {
      return invalidParam("count", "expected an integer from 2 to 100");
    }
    if (nodes.length === 0) return invalidParam("node_ids", "no nodes found");
    const parent = nodes[0].parent;
    if (!parent || nodes.some((n) => n.parent !== parent)) {
      return invalidParam("node_ids", "all nodes must share the same parent");
    }
    if (!hasApi(figma, "transformGroup")) return unsupported("figma.transformGroup is missing");

    const modifier =
      type === "linear"
        ? {
            type: "REPEAT",
            repeatType: "LINEAR",
            axis: "HORIZONTAL",
            unitType: "PIXELS",
            offset: params.spacing === undefined ? 16 : (params.spacing as number),
            count,
          }
        : {
            type: "REPEAT",
            repeatType: "RADIAL",
            unitType: "PIXELS",
            offset: params.radius === undefined ? 100 : (params.radius as number),
            count,
          };
    let index = Infinity;
    for (const n of nodes) {
      const i = parent.children ? parent.children.indexOf(n) : -1;
      if (i >= 0 && i < index) index = i;
    }
    let group: any;
    try {
      group = (figma as any).transformGroup(nodes, parent, index === Infinity ? 0 : index, [
        modifier,
      ]);
    } catch (err) {
      return invalidParam(
        "node_ids",
        err instanceof Error ? err.message : "cannot repeat these layers"
      );
    }
    // No node: revert must not treat the user's own layers inside the group as created.
    journal?.created(group.id);
    journal?.untracked?.(group, "moved " + nodes.length + " layers into the repeat group");
    figma.commitUndo();
    return { groupId: group.id, type, count };
  },
});

// --- apply_pattern ---
const TILES: Record<string, string> = {
  rect: "RECTANGULAR",
  hex_h: "HORIZONTAL_HEXAGONAL",
  hex_v: "VERTICAL_HEXAGONAL",
};

registerOperation({
  manifest: {
    name: "apply_pattern",
    kind: "write" as const,
    touches: ["fills", "strokes"] as const,
    description:
      "Replace the fills (or strokes) of layers with a pattern tiled from a source layer.",
    category: "draw" as const,
    params: {
      node_ids: { type: "string[]", required: true, description: "Node ids to update" },
      source_node_id: { type: "string", required: true, description: "Layer to tile" },
      target: { type: "string", required: false, description: "'fill' (default) or 'stroke'" },
      tile: {
        type: "string",
        required: false,
        description: "'rect' (default), 'hex_h' or 'hex_v'",
      },
      scale: { type: "number", required: false, description: "Scaling factor (default: 1)" },
      spacing: { type: "number", required: false, description: "Tile spacing in px (default: 0)" },
    },
    returns: "{ updated, skipped }",
  },
  async plan(ctx: OperationContext) {
    return planOver(ctx, nodesFromIds(ctx), "Apply a pattern to", "layers");
  },
  async execute(ctx: OperationContext) {
    const { params, figma, journal } = ctx;
    const target = (params.target as string) || "fill";
    if (target !== "fill" && target !== "stroke") {
      return invalidParam("target", "expected 'fill' or 'stroke'");
    }
    const tileKey = (params.tile as string) || "rect";
    if (!TILES[tileKey]) return invalidParam("tile", "expected rect, hex_h or hex_v");
    const sourceId = params.source_node_id;
    if (Array.isArray(params.node_ids) && params.node_ids.indexOf(sourceId) !== -1) {
      return invalidParam("source_node_id", "the source layer cannot also be a target");
    }
    const source = typeof sourceId === "string" ? await figma.getNodeByIdAsync(sourceId) : null;
    if (!source) return invalidParam("source_node_id", "source node not found");

    const spacing = params.spacing === undefined ? 0 : (params.spacing as number);
    const paint = {
      type: "PATTERN",
      sourceNodeId: source.id,
      tileType: TILES[tileKey],
      scalingFactor: params.scale === undefined ? 1 : (params.scale as number),
      spacing: { x: spacing, y: spacing },
      horizontalAlignment: "START",
    };
    const setter = target === "fill" ? "setFillsAsync" : "setStrokesAsync";
    const prop = target === "fill" ? "fills" : "strokes";
    let updated = 0;
    let skipped = 0;
    for (const node of ctx.nodes as any[]) {
      if (typeof node[setter] !== "function") {
        skipped++;
        continue;
      }
      journal?.before(node, prop);
      await node[setter]([paint]);
      updated++;
    }
    if (updated === 0 && skipped > 0) {
      return unsupported("pattern paints need " + setter + ", which these nodes lack");
    }
    figma.commitUndo();
    return { updated, skipped };
  },
});

// --- create_text_path ---
registerOperation({
  manifest: {
    name: "create_text_path",
    kind: "write" as const,
    touches: ["create"] as const,
    description: "Turn a vector layer into a text path and set its text.",
    category: "draw" as const,
    params: {
      node_id: { type: "string", required: true, description: "Vector node id" },
      text: { type: "string", required: true, description: "Text to set on the path" },
      font_size: { type: "number", required: false, description: "Font size (default: 16)" },
    },
    returns: "{ nodeId }",
  },
  async execute(ctx: OperationContext) {
    const { params, figma, journal } = ctx;
    if (!hasApi(figma, "createTextPath")) return unsupported("figma.createTextPath is missing");
    const id = params.node_id;
    const vector: any = typeof id === "string" ? await figma.getNodeByIdAsync(id) : null;
    if (!vector || vector.type !== "VECTOR") {
      return invalidParam("node_id", "expected the id of a VECTOR node");
    }
    if (typeof params.text !== "string") return invalidParam("text", "expected a string");
    const rawSize = params.font_size;
    let fontSize = 16;
    if (rawSize !== undefined && rawSize !== null) {
      if (typeof rawSize !== "number" || !isFinite(rawSize) || rawSize <= 0) {
        return invalidParam("font_size", "expected a positive number");
      }
      fontSize = rawSize;
    }
    await figma.loadFontAsync({ family: "Inter", style: "Regular" });
    // createTextPath removes the vector and puts the new node on the page:
    // remember where the vector sat so the text path can go back there.
    const parent: any = vector.parent;
    const index: number =
      parent && Array.isArray(parent.children) ? parent.children.indexOf(vector) : -1;
    let tp: any;
    try {
      tp = figma.createTextPath(vector, 0, 0);
    } catch (err) {
      return invalidParam(
        "node_id",
        err instanceof Error ? err.message : "cannot create a text path"
      );
    }
    if (
      parent &&
      parent.type !== "PAGE" &&
      index !== -1 &&
      tp.parent !== parent &&
      typeof parent.insertChild === "function"
    ) {
      parent.insertChild(index, tp);
    }
    tp.characters = params.text;
    tp.fontSize = fontSize;
    if (tp.id !== vector.id) {
      journal?.created(tp.id, tp);
      // Figma removed the source vector; revert cannot bring it back.
      journal?.untracked?.(tp, "removed the source vector " + String(id));
    } else journal?.untracked?.(tp, "converted the vector into a text path");
    figma.commitUndo();
    return { nodeId: tp.id as string };
  },
});
