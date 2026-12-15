import type { RGB, SessionContext } from "@pluginos/shared";
import { hexToRgb } from "@pluginos/shared";
import type { Recorder } from "../sandbox/figma-proxy";

export const MAX_RESULTS = 200;

/** Wall-clock budget for one scan call; Figma's plugin watchdog and the daemon timeout sit above it. */
export const SCAN_BUDGET_MS = 22000;

/** Nodes between budget/cancel/progress checks in budgetedScan. */
export const SCAN_CHECK_INTERVAL = 2000;

export const PAGE_SCAN_CONFIRM_THRESHOLD = 500;

export const GUARDED_OPS = new Set<string>([
  "lint_styles",
  "lint_detached",
  "lint_naming",
  "check_contrast",
  "check_touch_targets",
  "audit_spacing",
  "audit_text_styles",
  "find_non_style_colors",
  "analyze_overrides",
  "validate_ds_compliance",
  "audit_strokes",
  "audit_effects",
  "audit_motion",
  "lint_motion",
  "audit_shader_usage",
  "library_variable_coverage",
  "audit_grid_layouts",
  "audit_slots",
  "export_annotations",
]);

/**
 * Each node followed by every node inside it, each id once. Scan ops given a
 * selection or node_ids check what is inside the targets, not just the
 * targets themselves (a selected frame is audited with its contents).
 */
export function withDescendants(nodes: readonly SceneNode[]): SceneNode[] {
  const seen = new Set<string>();
  const out: SceneNode[] = [];
  const add = (n: SceneNode) => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    out.push(n);
  };
  for (const n of nodes) {
    add(n);
    const fa = (n as unknown as { findAll?: () => SceneNode[] }).findAll;
    if (typeof fa !== "function") continue;
    let inside: SceneNode[] = [];
    try {
      inside = fa.call(n);
    } catch {
      // Contents that cannot be read (e.g. a page not loaded): the node alone.
    }
    for (const d of inside) add(d);
  }
  return out;
}

/**
 * Cleanup writes that act inside their targets ("select a frame and clean it
 * up"). Targeted edits (set_fills, move_node, delete_node...) do not.
 */
export const DESCEND_WRITE_OPS = new Set<string>([
  "remove_hidden",
  "round_values",
  "rename_layers",
  "populate_text",
  "normalize_effects",
]);

/**
 * Ops that look inside their targets: a selection or node_ids also covers
 * every node inside them (the scan reads, list_fonts, extract_palette and the
 * cleanup writes). Other ops get exactly the targets.
 */
export const DESCEND_OPS = new Set<string>([
  ...GUARDED_OPS,
  "list_fonts",
  "extract_palette",
  ...DESCEND_WRITE_OPS,
]);

export interface OperationContext {
  /** Scope-resolved nodes — already computed by the dispatcher */
  readonly nodes: readonly SceneNode[];
  /** Raw params from the MCP call */
  readonly params: Record<string, unknown>;
  /** Parse "#RRGGBB" to {r,g,b} in 0-1 range */
  hexToRgb(hex: string): RGB;
  /** Maximum items to return in result arrays */
  readonly MAX_RESULTS: number;
  /** Typed Figma plugin API */
  readonly figma: PluginAPI;
  /** The MCP session this call comes from. */
  readonly session: SessionContext;
  /** `node_ids` that could not be found in this file. */
  readonly missing: string[];
  /**
   * Write journal recorder, defined for journaled write ops. Ops call
   * `before(node, prop)` before each journaled assignment, `created(id)` for
   * new nodes, and `removed(node)` right before `node.remove()`.
   */
  readonly journal?: Recorder;
  /**
   * Report progress on a long op. Throttled to one message per 500 ms; sends
   * nothing unless the daemon asked for progress. Each message resets the
   * daemon's idle timeout.
   */
  progress(done: number, total?: number, message?: string): void;
  /** True once the daemon sent CANCEL for this request: stop early and return what you have. */
  isCancelled(): boolean;
  /**
   * The daemon turns `_image` results into MCP image content (and caps
   * results). A beta.3 daemon does neither: it would pass base64 on as text.
   */
  readonly imagesSupported: boolean;
  /**
   * Set when a guard condition fires (e.g. no selection when scope defaults
   * to "selection" and nothing is selected, or page scan exceeds the node
   * threshold). Dispatcher short-circuits and returns this to the caller
   * without running the operation.
   */
  readonly guard?:
    | { error: string; _hint: string }
    | { requires_confirm: true; estimated_nodes: number; _hint: string };
}

export interface CreateOperationContextOptions {
  /** Optional operation name used for the massive-scan guard. */
  opName?: string;
  /** Nodes already resolved by the dispatcher (e.g. page targeting). */
  preResolvedNodes?: readonly SceneNode[];
  /** `node_ids` that could not be resolved (from resolveNodeIds). */
  missing?: string[];
  /** preResolvedNodes came from `node_ids` (scan ops add their descendants). */
  fromNodeIds?: boolean;
  /** The calling MCP session. */
  session?: SessionContext;
  /** Journal recorder for write ops. */
  journal?: Recorder;
  /** Progress sender for this request (see createProgressSender). Default: silent. */
  progress?: (done: number, total?: number, message?: string) => void;
  /** Whether this request was cancelled. Default: never. */
  isCancelled?: () => boolean;
  /** The daemon handles `_image` results (it sent `progress: true`, R10). Default: no. */
  imagesSupported?: boolean;
}

/** Minimum gap between two PROGRESS messages for one request. */
export const PROGRESS_MIN_INTERVAL_MS = 500;

/**
 * A request's ctx.progress: posts `ws-send` PROGRESS frames, at most one per
 * PROGRESS_MIN_INTERVAL_MS, and nothing when the request lacks
 * `progress: true` (a beta.3 daemon never asks). Throttled by comparing
 * timestamps, never by a timer: timers are clamped in background tabs.
 */
export function createProgressSender(
  id: string,
  enabled: boolean,
  post: ((msg: unknown) => void) | undefined,
  now: () => number = () => Date.now()
): (done: number, total?: number, message?: string) => void {
  let last: number | null = null;
  return (done, total, message) => {
    if (!enabled || !post || typeof done !== "number") return;
    const t = now();
    if (last !== null && t - last < PROGRESS_MIN_INTERVAL_MS) return;
    last = t;
    const payload: Record<string, unknown> = { type: "PROGRESS", id, done };
    if (typeof total === "number") payload.total = total;
    if (typeof message === "string") payload.message = message;
    try {
      post({ type: "ws-send", payload });
    } catch {
      // progress is best-effort; it never fails the op
    }
  };
}

/** Session used when a message carries none (pre-1.0 servers). */
export const NO_SESSION: SessionContext = { id: "unknown", label: "Claude" };

export function createOperationContext(
  params: Record<string, unknown>,
  defaultScope: "page" | "selection" = "page",
  options?: CreateOperationContextOptions
): OperationContext {
  const figmaApi = (globalThis as any).figma as PluginAPI | undefined;
  if (!figmaApi) {
    throw new Error("[PluginOS] figma global is not available in this runtime");
  }
  const explicitScope = typeof params.scope === "string";
  const scope = (params.scope as string) || defaultScope;

  // Cache for pre-resolved nodes (used both by guard check and lazy getter).
  let _nodes: readonly SceneNode[] | null = null;

  let guard: OperationContext["guard"];

  // Page-targeted scans arrive with nodes already resolved; skip the
  // selection/currentPage guards but still enforce the massive-scan cap.
  const descend = !!options?.opName && DESCEND_OPS.has(options.opName);
  if (options?.preResolvedNodes) {
    _nodes =
      descend && options.fromNodeIds
        ? withDescendants(options.preResolvedNodes)
        : options.preResolvedNodes;
    // node_ids are an explicit target: only a page scan asks to confirm.
    if (
      !options.fromNodeIds &&
      options.opName &&
      GUARDED_OPS.has(options.opName) &&
      params.confirm !== true &&
      _nodes.length > PAGE_SCAN_CONFIRM_THRESHOLD
    ) {
      guard = {
        requires_confirm: true,
        estimated_nodes: _nodes.length,
        _hint: `Target page has ${_nodes.length} nodes. Re-call with confirm: true to proceed.`,
      };
    }
  } else if (
    explicitScope &&
    scope === "selection" &&
    figmaApi.currentPage.selection.length === 0
  ) {
    guard = {
      error: `Nothing selected in ${figmaApi.root?.name ?? "this file"}`,
      _hint: 'pass scope: "page" or node_ids',
    };
  } else if (
    !explicitScope &&
    scope === "selection" &&
    figmaApi.currentPage.selection.length === 0
  ) {
    // Guard: no_selection fires when the resolved scope is "selection" (from the
    // defaultScope, not an explicit caller param) and nothing is selected.
    guard = {
      error: "no_selection",
      _hint:
        "Nothing is selected. Pass scope: 'page' with confirm: true to scan the full page, or select nodes in Figma first.",
    };
  } else if (
    scope === "page" &&
    options?.opName &&
    GUARDED_OPS.has(options.opName) &&
    params.confirm !== true
  ) {
    // Guard: massive-scan fires when a guarded op would scan the full page and
    // the node count exceeds PAGE_SCAN_CONFIRM_THRESHOLD.
    const allNodes = figmaApi.currentPage.findAll();
    if (allNodes.length > PAGE_SCAN_CONFIRM_THRESHOLD) {
      // Cache the resolved nodes so ctx.nodes doesn't re-fetch.
      _nodes = allNodes as readonly SceneNode[];
      guard = {
        requires_confirm: true,
        estimated_nodes: allNodes.length,
        _hint: `Page has ${allNodes.length} nodes. Re-call with confirm: true to proceed, or narrow with scope: 'selection' or node_id.`,
      };
    }
  }

  return {
    get nodes(): readonly SceneNode[] {
      if (_nodes === null) {
        if (scope === "selection") {
          const sel = figmaApi.currentPage.selection;
          _nodes = descend ? withDescendants(sel) : sel;
        } else {
          _nodes = figmaApi.currentPage.findAll();
        }
      }
      return _nodes;
    },
    params,
    hexToRgb,
    MAX_RESULTS,
    figma: figmaApi,
    session: options?.session ?? NO_SESSION,
    missing: options?.missing ?? [],
    journal: options?.journal,
    progress: options?.progress ?? (() => {}),
    isCancelled: options?.isCancelled ?? (() => false),
    imagesSupported: options?.imagesSupported === true,
    guard,
  };
}

/**
 * Resolve `params.node_ids` through figma.getNodeByIdAsync. Returns null when
 * the caller passed none. Unknown ids are reported in `missing`.
 */
export async function resolveNodeIds(
  params: Record<string, unknown>,
  figmaApi: PluginAPI
): Promise<{ nodes: SceneNode[]; missing: string[] } | null> {
  const ids = params.node_ids;
  if (!Array.isArray(ids) || ids.length === 0) return null;
  const nodes: SceneNode[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const node = typeof id === "string" ? await figmaApi.getNodeByIdAsync(id) : null;
    if (node && node.type !== "DOCUMENT" && node.type !== "PAGE") nodes.push(node as SceneNode);
    else missing.push(String(id));
  }
  return { nodes, missing };
}

/**
 * createOperationContext plus `node_ids` resolution (async). `node_ids`
 * takes precedence over `scope` and over page targeting.
 */
export async function createOperationContextAsync(
  params: Record<string, unknown>,
  defaultScope: "page" | "selection" = "page",
  options?: CreateOperationContextOptions
): Promise<OperationContext> {
  const figmaApi = (globalThis as any).figma as PluginAPI | undefined;
  if (!figmaApi) {
    throw new Error("[PluginOS] figma global is not available in this runtime");
  }
  const byId = await resolveNodeIds(params, figmaApi);
  if (!byId) return createOperationContext(params, defaultScope, options);
  // Reading inside a node on another page needs that page loaded
  // (dynamic-page access); never figma.loadAllPagesAsync.
  if (options?.opName && DESCEND_OPS.has(options.opName)) {
    const pages = new Set<any>();
    for (const n of byId.nodes) {
      let cur: any = n.parent;
      while (cur && cur.type !== "PAGE") cur = cur.parent;
      if (cur && cur !== figmaApi.currentPage) pages.add(cur);
    }
    for (const page of pages) {
      if (typeof page.loadAsync === "function") {
        try {
          await page.loadAsync();
        } catch {
          // withDescendants falls back to the node alone.
        }
      }
    }
  }
  return createOperationContext(params, defaultScope, {
    ...options,
    preResolvedNodes: byId.nodes,
    missing: byId.missing,
    fromNodeIds: true,
  });
}

export interface PageResolution {
  nodes?: readonly SceneNode[];
  pageName?: string;
  error?: string;
  available_pages?: string[];
}

/**
 * When params carry page_name/page_id, load only the target page
 * (page.loadAsync; never figma.loadAllPagesAsync under dynamic-page) and
 * return its nodes WITHOUT changing figma.currentPage (viewport stays put).
 * Returns null when no page targeting was requested.
 */
export async function resolvePageTarget(
  params: Record<string, unknown>,
  figmaApi: PluginAPI
): Promise<PageResolution | null> {
  const pageName = typeof params.page_name === "string" ? params.page_name : undefined;
  const pageId = typeof params.page_id === "string" ? params.page_id : undefined;
  if (!pageName && !pageId) return null;

  const pages = figmaApi.root.children.filter((c) => c.type === "PAGE") as PageNode[];
  const target = pages.find(
    (p) => (pageId && p.id === pageId) || (pageName && p.name === pageName)
  );
  if (!target) {
    return {
      error: `Page '${pageId || pageName}' not found`,
      available_pages: pages.map((p) => p.name),
    };
  }
  await target.loadAsync();
  return { nodes: target.findAll() as readonly SceneNode[], pageName: target.name };
}

/**
 * Warn-on-empty: a page-scope scan that matches 0 nodes is almost always the
 * wrong page. Skipped when node_ids were given and some were missing (the
 * emptiness is then about the ids, reported as missing_node_ids).
 */
export function withEmptyPageHint(
  result: unknown,
  info: { usedPageScope: boolean; pageName?: string; nodeCount: number; missingCount: number }
): unknown {
  if (
    info.usedPageScope &&
    info.missingCount === 0 &&
    info.nodeCount === 0 &&
    result &&
    typeof result === "object" &&
    !(result as any)._hint
  ) {
    return {
      ...(result as object),
      _hint: `Page ${info.pageName ? `'${info.pageName}' ` : ""}has 0 nodes — likely the wrong page. Pass page_name to target a specific page.`,
    };
  }
  return result;
}
