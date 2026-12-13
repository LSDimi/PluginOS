// Figma Motion operations: audit, lint, apply styles, stagger, keyframes, export.
// Motion is runtime-gated per user, so every op feature-detects `figma.motion`
// and returns `unsupported` instead of throwing when it is absent.
import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";
import { loadPagesOf, planOver } from "./plan-util";
import { hasApi, parseJsonParam, unsupported } from "./support";

const NOT_ENABLED = "Figma Motion is not enabled for this account or file";
const STYLE_PREFIX = "motion.preset_name.";
const MAX_EXPORT_BYTES = 52428800;
// ~0x8000 bytes, but a multiple of 3 so the per-chunk base64 strings concatenate without mid-stream padding.
const CHUNK = 0x7ffe;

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

const KEYFRAME_FIELDS = [
  "CORNER_RADIUS",
  "STROKE_WEIGHT",
  "STACK_SPACING",
  "STACK_PADDING_LEFT",
  "STACK_PADDING_TOP",
  "STACK_PADDING_RIGHT",
  "STACK_PADDING_BOTTOM",
  "WIDTH",
  "HEIGHT",
  "RECTANGLE_TOP_LEFT_CORNER_RADIUS",
  "RECTANGLE_TOP_RIGHT_CORNER_RADIUS",
  "RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS",
  "RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS",
  "BORDER_TOP_WEIGHT",
  "BORDER_BOTTOM_WEIGHT",
  "BORDER_LEFT_WEIGHT",
  "BORDER_RIGHT_WEIGHT",
  "STACK_COUNTER_SPACING",
  "OPACITY",
  "GRID_ROW_GAP",
  "GRID_COLUMN_GAP",
  "TRANSLATION_X",
  "TRANSLATION_Y",
  "ROTATION",
  "SCALE_X",
  "SCALE_Y",
  "PATH_TRIM_START",
  "PATH_TRIM_END",
  "TRANSFORM_3D_TRANSLATION_Z",
  "TRANSFORM_3D_ROTATION_X",
  "TRANSFORM_3D_ROTATION_Y",
  "TRANSFORM_3D_ROTATION_Z",
  "SCENE_3D_PERSPECTIVE",
];

// Easings that need no extra function data (CUSTOM_* need bezier/spring parameters).
const EASINGS = [
  "EASE_IN",
  "EASE_OUT",
  "EASE_IN_AND_OUT",
  "LINEAR",
  "EASE_IN_BACK",
  "EASE_OUT_BACK",
  "EASE_IN_AND_OUT_BACK",
  "GENTLE",
  "QUICK",
  "BOUNCY",
  "SLOW",
  "HOLD",
];

function invalid(param: string, reason: string, hint: string) {
  return { error: "invalid_param" as const, param, reason, _hint: hint };
}

function isNotSupportedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /not a supported API/i.test(msg);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface StyleEntry {
  styleId: string;
  name: string;
  type?: string;
}

function shortName(name: string): string {
  return name.indexOf(STYLE_PREFIX) === 0 ? name.slice(STYLE_PREFIX.length) : name;
}

/** The available Figma animation styles (the call may be sync or a Promise). */
async function listStyles(figma: any): Promise<StyleEntry[]> {
  let v = figma.motion.figmaAnimationStyles();
  if (v && typeof v.then === "function") v = await v;
  return Array.isArray(v) ? (v as StyleEntry[]) : [];
}

function findStyle(styles: StyleEntry[], key: string): StyleEntry | null {
  for (const s of styles) if (s.styleId === key) return s;
  for (const s of styles) if (s.name === key) return s;
  for (const s of styles) if (shortName(s.name) === key) return s;
  return null;
}

function styleHint(styles: StyleEntry[]): string {
  const names = styles.slice(0, 10).map((s) => shortName(s.name));
  return names.length > 0
    ? "Available styles: " + names.join(", ") + "."
    : "No animation styles are available in this file.";
}

/** `hasApi(figma, "motion")` plus the `figmaAnimationStyles` function used by writes. */
function motionMissing(figma: any, needStyles: boolean): boolean {
  if (!hasApi(figma, "motion")) return true;
  return needStyles && typeof figma.motion.figmaAnimationStyles !== "function";
}

// --- Reading motion state off a node ---

interface MotionInfo {
  styles: number;
  tracks: number;
  durationMs: number;
  easings: string[];
  unbound: boolean;
  topLevel: boolean;
}

function isBound(easing: any): boolean {
  return !!easing && easing.type === "VARIABLE_ALIAS";
}

function easingName(easing: any): string {
  if (!easing) return "";
  return isBound(easing) ? "VARIABLE_ALIAS" : String(easing.type || "");
}

function isTrack(v: any): boolean {
  return !!v && typeof v === "object" && Array.isArray(v.keyframes);
}

/**
 * Every keyframe track on a node: top-level property tracks, plus the
 * fills/strokes/effects entries (an effect entry maps field names to tracks,
 * and any entry may carry `properties` with more tracks).
 */
function collectTracks(map: any): any[] {
  const out: any[] = [];
  if (!map || typeof map !== "object") return out;
  for (const key of Object.keys(map)) {
    const v = map[key];
    if (!v || typeof v !== "object") continue;
    if (key !== "fills" && key !== "strokes" && key !== "effects") {
      if (isTrack(v)) out.push(v);
      continue;
    }
    for (const idx of Object.keys(v)) {
      const entry = v[idx];
      if (!entry || typeof entry !== "object") continue;
      if (isTrack(entry)) {
        out.push(entry);
        continue;
      }
      for (const field of Object.keys(entry)) {
        if (field === "properties") continue;
        if (isTrack(entry[field])) out.push(entry[field]);
      }
      const props = entry.properties;
      if (props && typeof props === "object") {
        for (const name of Object.keys(props)) if (isTrack(props[name])) out.push(props[name]);
      }
    }
  }
  return out;
}

function readMotion(node: any): MotionInfo {
  const styles: any[] = Array.isArray(node.animationStyles) ? node.animationStyles : [];
  const tracks = collectTracks(node.manualKeyframeTracks);
  let durationMs = 0;
  const easings: string[] = [];
  let unbound = false;

  const note = (e: any) => {
    if (!e) return;
    easings.push(easingName(e));
    if (!isBound(e)) unbound = true;
  };

  for (const s of styles) {
    const end = ((s.timelineOffset || 0) + (s.duration || 0)) * 1000;
    if (end > durationMs) durationMs = end;
    const props = s.props || {};
    for (const key of Object.keys(props)) if (/easing/i.test(key)) note(props[key]);
  }
  for (const track of tracks) {
    const kfs: any[] = track.keyframes || [];
    for (const kf of kfs) {
      const end = (kf.timelinePosition || 0) * 1000;
      if (end > durationMs) durationMs = end;
      note(kf.easing);
    }
  }
  // Not node.timelines: Figma reports a default 2 s timeline on every node,
  // animated or not, so it says nothing about this node's animation.
  return {
    styles: styles.length,
    tracks: tracks.length,
    durationMs: Math.round(durationMs),
    easings,
    unbound,
    topLevel: !!node.parent && node.parent.type === "PAGE",
  };
}

function isAnimated(info: MotionInfo): boolean {
  return info.styles > 0 || info.tracks > 0;
}

// --- audit_motion ---
registerOperation({
  manifest: {
    name: "audit_motion",
    kind: "read" as const,
    description:
      "List animated layers (Figma Motion): styles, tracks, duration, easing and whether easing is bound to a variable. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "motion" as const,
    defaultScope: "selection",
    params: { ...SCAN_PARAMS },
    returns:
      "{ animated_nodes: Array<{nodeId, nodeName, styles, tracks, duration_ms, easing, easing_bound, top_level}>, counts: {animated, unbound_easing, no_easing, top_level}, summary, partial?, scanned?, total?, next_offset? } | { error, _hint }",
  },
  async execute(ctx: OperationContext) {
    if (motionMissing(ctx.figma, false)) return unsupported(NOT_ENABLED);
    const rows: Array<Record<string, unknown>> = [];
    const counts = { animated: 0, unbound_easing: 0, no_easing: 0, top_level: 0 };
    let blocked = false;
    const scan = await budgetedScan(
      ctx.nodes,
      (node) => {
        if (blocked) return;
        let info: MotionInfo;
        try {
          info = readMotion(node);
        } catch (err) {
          if (isNotSupportedError(err)) blocked = true;
          return;
        }
        if (!isAnimated(info)) return;
        const bound = info.easings.length > 0 && !info.unbound;
        counts.animated++;
        if (info.unbound) counts.unbound_easing++;
        if (info.easings.length === 0) counts.no_easing++;
        if (info.topLevel) counts.top_level++;
        rows.push({
          nodeId: node.id,
          nodeName: node.name,
          styles: info.styles,
          tracks: info.tracks,
          duration_ms: info.durationMs,
          easing: info.easings.length > 0 ? info.easings[0] : null,
          easing_bound: bound,
          top_level: info.topLevel,
        });
      },
      scanOptions(ctx)
    );
    if (blocked) return unsupported(NOT_ENABLED);
    return {
      animated_nodes: rows.slice(0, ctx.MAX_RESULTS),
      counts,
      summary: `Scanned ${scan.scanned} of ${ctx.nodes.length} nodes. ${counts.animated} animated, ${counts.unbound_easing} with unbound easing, ${counts.no_easing} with no easing, ${counts.top_level} top-level.`,
      ...partialFields(scan),
    };
  },
});

// --- lint_motion ---
registerOperation({
  manifest: {
    name: "lint_motion",
    kind: "read" as const,
    description:
      "Lint Figma Motion: durations over a limit, easing not bound to a variable, linear easing, and layers with too many tracks. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "motion" as const,
    defaultScope: "selection",
    params: {
      ...SCAN_PARAMS,
      max_duration_ms: {
        type: "number",
        required: false,
        description: "Longest allowed animation in ms (default 1000).",
      },
    },
    returns:
      "{ issues: Array<{nodeId, nodeName, rule, detail}>, total_issues, summary, partial?, scanned?, total?, next_offset? } | { error, _hint }",
  },
  async execute(ctx: OperationContext) {
    if (motionMissing(ctx.figma, false)) return unsupported(NOT_ENABLED);
    const rawMax = ctx.params.max_duration_ms;
    const maxMs =
      typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= 0 ? rawMax : 1000;
    const issues: Array<{ nodeId: string; nodeName: string; rule: string; detail: string }> = [];
    let blocked = false;
    const scan = await budgetedScan(
      ctx.nodes,
      (node) => {
        if (blocked) return;
        let info: MotionInfo;
        try {
          info = readMotion(node);
        } catch (err) {
          if (isNotSupportedError(err)) blocked = true;
          return;
        }
        if (!isAnimated(info)) return;
        const add = (rule: string, detail: string) =>
          issues.push({ nodeId: node.id, nodeName: node.name, rule, detail });
        if (info.durationMs > maxMs) {
          add("duration_over_max", `Animation runs ${info.durationMs} ms (max ${maxMs} ms).`);
        }
        if (info.unbound) {
          add("easing_not_bound", "Easing is not bound to an easing variable.");
        }
        if (info.easings.indexOf("LINEAR") !== -1) {
          add("linear_easing", "Linear easing feels mechanical for UI motion.");
        }
        if (info.tracks > 3) {
          add("too_many_tracks", `${info.tracks} keyframe tracks (max 3).`);
        }
      },
      scanOptions(ctx)
    );
    if (blocked) return unsupported(NOT_ENABLED);
    return {
      issues: issues.slice(0, ctx.MAX_RESULTS),
      total_issues: issues.length,
      summary: `Scanned ${scan.scanned} of ${ctx.nodes.length} nodes. Found ${issues.length} motion issues.`,
      ...partialFields(scan),
    };
  },
});

// --- apply_animation_style ---
const WRITE_FLAGS = {
  kind: "write" as const,
  journaled: false as const,
  checkpoint: true as const,
  touches: [] as const,
};

function applyFailure(err: unknown, updated: number) {
  if (isNotSupportedError(err)) return unsupported(NOT_ENABLED);
  return {
    error: "apply_failed" as const,
    reason: errorMessage(err),
    updated,
    _hint: `Figma rejected the style after ${updated} layer(s) were changed. Restore the checkpoint to undo them.`,
  };
}

/** Seconds from an optional ms param; null when absent, `false` when invalid. */
function msParam(v: unknown): number | null | false {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return false;
  return v / 1000;
}

function styleConfig(style: StyleEntry, duration: number | null, offset: number | null): any {
  if (style.type === "CUSTOM") {
    return { type: "CUSTOM", timelineOffset: offset === null ? 0 : offset };
  }
  const cfg: Record<string, number> = {};
  if (duration !== null) cfg.duration = duration;
  if (offset !== null) cfg.timelineOffset = offset;
  return cfg;
}

registerOperation({
  manifest: {
    name: "apply_animation_style",
    ...WRITE_FLAGS,
    description:
      "Apply a Figma Motion animation style (by id or name, e.g. 'opacity') to layers, with optional duration and delay in ms. Not journaled: a checkpoint is taken first.",
    category: "motion" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: true,
        description: "Layers to animate.",
      },
      style: {
        type: "string",
        required: true,
        description: "Animation style id or name (e.g. 'opacity', 'position').",
      },
      duration_ms: { type: "number", required: false, description: "Duration in ms." },
      delay_ms: { type: "number", required: false, description: "Timeline offset in ms." },
    },
    returns: "{ updated, styleId } | { error, _hint }",
  },
  async plan(ctx: OperationContext) {
    // Without Motion the op returns `unsupported`; plan nothing so it gets there.
    if (motionMissing(ctx.figma, true)) {
      return { nodeIds: [], pageIds: [], summary: "Nothing to change.", sample: [] };
    }
    await loadPagesOf(ctx.figma, ctx.nodes);
    return planOver(ctx, ctx.nodes, "Animate", "layers");
  },
  async execute(ctx: OperationContext) {
    const figma = ctx.figma as any;
    if (motionMissing(figma, true)) return unsupported(NOT_ENABLED);
    const key = ctx.params.style;
    if (typeof key !== "string" || !key) {
      return invalid("style", "style is required", "Pass a style id or name.");
    }
    if (ctx.nodes.length === 0) {
      return invalid("node_ids", "no layers found", "Pass node_ids of layers to animate.");
    }
    const duration = msParam(ctx.params.duration_ms);
    if (duration === false) {
      return invalid("duration_ms", "must be a non-negative number", "Pass milliseconds.");
    }
    const offset = msParam(ctx.params.delay_ms);
    if (offset === false) {
      return invalid("delay_ms", "must be a non-negative number", "Pass milliseconds.");
    }
    let styles: StyleEntry[];
    try {
      styles = await listStyles(figma);
    } catch (err) {
      if (isNotSupportedError(err)) return unsupported(NOT_ENABLED);
      throw err;
    }
    const style = findStyle(styles, key);
    if (!style) return invalid("style", `unknown style: ${key}`, styleHint(styles));
    for (const n of ctx.nodes as any[]) {
      if (typeof n.applyAnimationStyle !== "function") return unsupported(NOT_ENABLED);
    }
    let updated = 0;
    try {
      for (const n of ctx.nodes as any[]) {
        n.applyAnimationStyle(style.styleId, styleConfig(style, duration, offset));
        updated++;
      }
    } catch (err) {
      figma.commitUndo();
      return applyFailure(err, updated);
    }
    figma.commitUndo();
    return { updated, styleId: style.styleId };
  },
});

// --- create_stagger ---
registerOperation({
  manifest: {
    name: "create_stagger",
    ...WRITE_FLAGS,
    description:
      "Stagger an animation style across layers: layer i starts i * step_ms later. For one text layer, applies the native TextStagger style when available. Not journaled: a checkpoint is taken first.",
    category: "motion" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: true,
        description: "Layers in stagger order.",
      },
      style: {
        type: "string",
        required: true,
        description: "Animation style id or name (e.g. 'opacity').",
      },
      step_ms: {
        type: "number",
        required: false,
        description: "Delay between layers (default 80).",
      },
      duration_ms: { type: "number", required: false, description: "Duration per layer in ms." },
    },
    returns: "{ updated, step_ms, styleId } | { error, _hint }",
  },
  async plan(ctx: OperationContext) {
    if (motionMissing(ctx.figma, true)) {
      return { nodeIds: [], pageIds: [], summary: "Nothing to change.", sample: [] };
    }
    await loadPagesOf(ctx.figma, ctx.nodes);
    return planOver(ctx, ctx.nodes, "Stagger", "layers");
  },
  async execute(ctx: OperationContext) {
    const figma = ctx.figma as any;
    if (motionMissing(figma, true)) return unsupported(NOT_ENABLED);
    const key = ctx.params.style;
    if (typeof key !== "string" || !key) {
      return invalid("style", "style is required", "Pass a style id or name.");
    }
    if (ctx.nodes.length === 0) {
      return invalid("node_ids", "no layers found", "Pass node_ids of layers to stagger.");
    }
    const rawStep = ctx.params.step_ms;
    const step =
      rawStep === undefined || rawStep === null
        ? 80
        : typeof rawStep === "number" && Number.isFinite(rawStep) && rawStep >= 0
          ? rawStep
          : -1;
    if (step < 0) return invalid("step_ms", "must be a non-negative number", "Pass milliseconds.");
    const duration = msParam(ctx.params.duration_ms);
    if (duration === false) {
      return invalid("duration_ms", "must be a non-negative number", "Pass milliseconds.");
    }
    let styles: StyleEntry[];
    try {
      styles = await listStyles(figma);
    } catch (err) {
      if (isNotSupportedError(err)) return unsupported(NOT_ENABLED);
      throw err;
    }
    const nodes = ctx.nodes as any[];
    for (const n of nodes) {
      if (typeof n.applyAnimationStyle !== "function") return unsupported(NOT_ENABLED);
    }
    // One text layer: the native TextStagger style staggers its characters.
    if (nodes.length === 1 && nodes[0].type === "TEXT") {
      let textStyle: StyleEntry | null = null;
      for (const s of styles) if (shortName(s.name) === "text_stagger") textStyle = s;
      if (textStyle) {
        try {
          nodes[0].applyAnimationStyle(textStyle.styleId, styleConfig(textStyle, duration, 0));
        } catch (err) {
          figma.commitUndo();
          return applyFailure(err, 0);
        }
        figma.commitUndo();
        return { updated: 1, step_ms: step, styleId: textStyle.styleId };
      }
    }
    const style = findStyle(styles, key);
    if (!style) return invalid("style", `unknown style: ${key}`, styleHint(styles));
    let done = 0;
    try {
      for (let i = 0; i < nodes.length; i++) {
        nodes[i].applyAnimationStyle(
          style.styleId,
          styleConfig(style, duration, (i * step) / 1000)
        );
        done++;
      }
    } catch (err) {
      figma.commitUndo();
      return applyFailure(err, done);
    }
    figma.commitUndo();
    return { updated: nodes.length, step_ms: step, styleId: style.styleId };
  },
});

// --- set_keyframes ---
registerOperation({
  manifest: {
    name: "set_keyframes",
    ...WRITE_FLAGS,
    description:
      'Set a manual keyframe track on one layer for one animatable property. keyframes is a JSON string like [{"t":0,"value":0},{"t":500,"value":1}] (t in ms, ascending). Not journaled: a checkpoint is taken first.',
    category: "motion" as const,
    params: {
      node_id: { type: "string", required: true, description: "The layer to animate." },
      field: {
        type: "string",
        required: true,
        description: "Property to animate, e.g. OPACITY, TRANSLATION_X, ROTATION, SCALE_X, WIDTH.",
      },
      keyframes: {
        type: "string",
        required: true,
        description: 'JSON string: [{"t": <ms>, "value": <number>}, ...], 2 or more, ascending t.',
      },
      easing: {
        type: "string",
        required: false,
        description: "Easing for every keyframe (default EASE_IN_AND_OUT).",
      },
    },
    returns: "{ nodeId, field, keyframes } | { error, _hint }",
  },
  async execute(ctx: OperationContext) {
    const figma = ctx.figma as any;
    if (motionMissing(figma, false)) return unsupported(NOT_ENABLED);
    const p = ctx.params;
    const field = p.field;
    if (typeof field !== "string" || KEYFRAME_FIELDS.indexOf(field) === -1) {
      return invalid(
        "field",
        `unknown field: ${String(field)}`,
        "Use one of: " + KEYFRAME_FIELDS.slice(0, 12).join(", ") + ", ..."
      );
    }
    const easing = p.easing === undefined || p.easing === null ? "EASE_IN_AND_OUT" : p.easing;
    if (typeof easing !== "string" || EASINGS.indexOf(easing) === -1) {
      return invalid(
        "easing",
        `unknown easing: ${String(easing)}`,
        "Use one of: " + EASINGS.join(", ")
      );
    }
    const parsed = parseJsonParam<Array<{ t: unknown; value: unknown }>>(p.keyframes, "keyframes");
    if (!parsed.ok) return parsed.error;
    const list = parsed.value;
    const shape = 'Pass [{"t": <ms>, "value": <number>}, ...] with 2 or more ascending items.';
    if (!Array.isArray(list) || list.length < 2) {
      return invalid("keyframes", "need at least 2 keyframes", shape);
    }
    let prev = -1;
    for (const kf of list) {
      const ok =
        kf &&
        typeof kf.t === "number" &&
        Number.isFinite(kf.t) &&
        kf.t >= 0 &&
        typeof kf.value === "number" &&
        Number.isFinite(kf.value);
      if (!ok) return invalid("keyframes", "each keyframe needs numeric t and value", shape);
      if ((kf.t as number) <= prev) {
        return invalid("keyframes", "t must be strictly ascending", shape);
      }
      prev = kf.t as number;
    }
    if (typeof p.node_id !== "string" || !p.node_id) {
      return invalid("node_id", "node_id is required", "Pass the id of the layer to animate.");
    }
    const node = (await figma.getNodeByIdAsync(p.node_id)) as any;
    if (!node) {
      return {
        error: "not_found",
        _hint: `No node found for: ${p.node_id}. Pass the id of a node that exists in this file.`,
      };
    }
    if (typeof node.applyManualKeyframeTrack !== "function") return unsupported(NOT_ENABLED);
    await loadPagesOf(figma, [node]);
    const track = {
      keyframes: list.map((kf) => ({
        timelinePosition: (kf.t as number) / 1000,
        value: { type: "FLOAT", value: kf.value as number },
        easing: { type: easing },
      })),
    };
    try {
      node.applyManualKeyframeTrack({ type: "PROPERTY", name: field }, track);
    } catch (err) {
      if (isNotSupportedError(err)) return unsupported(NOT_ENABLED);
      return {
        error: "keyframes_rejected",
        reason: errorMessage(err),
        _hint:
          "Figma rejected the track: check the field fits this layer and the values are in range (PATH_TRIM values are at most 1).",
      };
    }
    figma.commitUndo();
    return { nodeId: node.id, field, keyframes: list.length };
  },
});

// --- export_motion ---
const FORMATS: Record<string, { figma: "MP4" | "GIF" | "WEBM"; mime: string }> = {
  mp4: { figma: "MP4", mime: "video/mp4" },
  gif: { figma: "GIF", mime: "image/gif" },
  webm: { figma: "WEBM", mime: "video/webm" },
};

/** A file name with no directory part: path characters and control characters become "_". */
function safeFileName(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    out += c < 32 || '\\/:*?"<>|'.indexOf(name.charAt(i)) !== -1 ? "_" : name.charAt(i);
  }
  return out;
}

/** Animation usually sits on children: true when any descendant has styles or tracks. */
function hasAnimatedDescendant(node: any): boolean {
  const stack: any[] = Array.isArray(node.children) ? node.children.slice().reverse() : [];
  while (stack.length > 0) {
    const d = stack.pop();
    try {
      if (isAnimated(readMotion(d))) return true;
    } catch {
      // A node that cannot be read is not animated.
    }
    if (Array.isArray(d.children))
      for (let i = d.children.length - 1; i >= 0; i--) stack.push(d.children[i]);
  }
  return false;
}

function pageOfNode(n: any): any {
  let cur = n;
  while (cur && cur.type !== "PAGE") cur = cur.parent;
  return cur;
}

registerOperation({
  manifest: {
    name: "export_motion",
    kind: "read" as const,
    nodeScope: false as const,
    description:
      "Export an animated top-level frame as an MP4, GIF or WebM file. The file is saved by the PluginOS daemon and its path returned.",
    category: "motion" as const,
    params: {
      node_id: { type: "string", required: true, description: "Top-level animated frame." },
      format: { type: "string", required: false, description: "'mp4' (default), 'gif' or 'webm'." },
      fps: {
        type: "number",
        required: false,
        description:
          "mp4/webm: 12, 24 (default), 30 or 60. gif: 8, 12, 15, 24 or 30 (60 becomes 30).",
      },
      quality: {
        type: "string",
        required: false,
        description: "'LOW', 'MEDIUM' (default) or 'HIGH'. Ignored for gif.",
      },
      max_size: {
        type: "number",
        required: false,
        description: "Longest side in px, 100-1600 (default 800).",
      },
    },
    returns: "{ node_id, name, format, bytes, _file: { data, mimeType, name } } | { error, _hint }",
  },
  async execute(ctx: OperationContext) {
    const figma = ctx.figma as any;
    if (motionMissing(figma, false)) return unsupported(NOT_ENABLED);
    if (!ctx.imagesSupported) {
      return { error: "daemon_too_old", _hint: "Update PluginOS: run npx pluginos doctor." };
    }
    const p = ctx.params;
    const formatKey =
      p.format === undefined || p.format === null ? "mp4" : String(p.format).toLowerCase();
    const format = FORMATS[formatKey];
    if (!format) return invalid("format", `unknown format: ${formatKey}`, "Use mp4, gif or webm.");
    const fps = p.fps === undefined || p.fps === null ? 24 : p.fps;
    const isGif = format.figma === "GIF";
    // GIF takes 8, 12, 15, 24 or 30 (60 is mapped to 30); MP4/WebM take 12, 24, 30 or 60.
    const allowed = isGif ? [8, 12, 15, 24, 30, 60] : [12, 24, 30, 60];
    if (typeof fps !== "number" || allowed.indexOf(fps) === -1) {
      return invalid(
        "fps",
        `unsupported fps: ${String(fps)}`,
        isGif ? "For gif use 8, 12, 15, 24 or 30." : "Use 12, 24, 30 or 60."
      );
    }
    const quality = p.quality === undefined || p.quality === null ? "MEDIUM" : p.quality;
    if (quality !== "LOW" && quality !== "MEDIUM" && quality !== "HIGH") {
      return invalid("quality", `unknown quality: ${String(quality)}`, "Use LOW, MEDIUM or HIGH.");
    }
    const maxSize = Math.min(
      1600,
      Math.max(
        100,
        typeof p.max_size === "number" && Number.isFinite(p.max_size) ? Math.round(p.max_size) : 800
      )
    );
    if (typeof p.node_id !== "string" || !p.node_id) {
      return invalid(
        "node_id",
        "node_id is required",
        "Pass the id of a top-level animated frame."
      );
    }
    const node = (await figma.getNodeByIdAsync(p.node_id)) as any;
    if (!node) {
      return {
        error: "not_found",
        _hint: `No node found for: ${p.node_id}. Pass the id of a node that exists in this file.`,
      };
    }
    if (typeof node.exportAsync !== "function") {
      return {
        error: "not_exportable",
        _hint: "Pass a top-level frame, not a page or the document.",
      };
    }
    const page = pageOfNode(node);
    if (page && typeof page.loadAsync === "function") await page.loadAsync();
    if (!node.parent || node.parent.type !== "PAGE") {
      return {
        error: "not_top_level",
        _hint:
          "Motion exports a top-level frame (a direct child of the page). Pass its id instead.",
      };
    }
    let info: MotionInfo;
    try {
      info = readMotion(node);
    } catch (err) {
      if (isNotSupportedError(err)) return unsupported(NOT_ENABLED);
      throw err;
    }
    if (!isAnimated(info) && !hasAnimatedDescendant(node)) {
      return {
        error: "not_animated",
        _hint: "The frame has no animation. Add one with apply_animation_style or set_keyframes.",
      };
    }
    ctx.progress(0, 2, "Rendering animation");
    const width = node.width || 0;
    const height = node.height || 0;
    const side = Math.max(1, Math.min(maxSize, Math.ceil(Math.max(width, height))));
    const constraint =
      width >= height
        ? { type: "WIDTH" as const, value: side }
        : { type: "HEIGHT" as const, value: side };
    const settings: any = { format: format.figma, constraint };
    settings.fps = isGif && fps === 60 ? 30 : fps;
    if (!isGif) settings.quality = quality;
    let bytes: Uint8Array;
    try {
      bytes = await node.exportAsync(settings);
    } catch (err) {
      if (isNotSupportedError(err)) return unsupported(NOT_ENABLED);
      if (/cannot export node as video/i.test(errorMessage(err))) {
        return {
          error: "not_animated",
          _hint:
            "Figma found no animation to export. Add one with apply_animation_style or set_keyframes.",
        };
      }
      if (!isAnimated(info) && /video export failed/i.test(errorMessage(err))) {
        // Live Figma: a frame whose only animation sits on its children can fail
        // to export; animating the frame itself fixes it.
        return {
          error: "not_animated",
          reason: errorMessage(err),
          _hint:
            "Figma could not export this frame: its animation is only on child layers. Add an animation to the frame itself (apply_animation_style on node_id), then export again.",
        };
      }
      return {
        error: "export_failed",
        reason: errorMessage(err),
        _hint: "Figma could not export the animation. Try a smaller max_size or lower fps.",
      };
    }
    if (bytes.length > MAX_EXPORT_BYTES) {
      return {
        error: "export_too_large",
        bytes: bytes.length,
        _hint:
          "The export is over 50 MB. Lower max_size or fps, use quality LOW, or export a gif at lower fps.",
      };
    }
    ctx.progress(1, 2, "Encoding");
    if (ctx.isCancelled()) {
      return { error: "cancelled", _hint: "The export was cancelled; no file was produced." };
    }
    let data = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      data += figma.base64Encode(bytes.subarray(i, i + CHUNK));
    }
    const base = safeFileName(String(node.name || "motion"));
    return {
      node_id: node.id,
      name: node.name,
      format: formatKey,
      bytes: bytes.length,
      _file: { data, mimeType: format.mime, name: `${base}.${formatKey}` },
    };
  },
});
