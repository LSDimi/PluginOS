import type { EditorType } from "./protocol.js";

export type OperationCategory =
  | "lint"
  | "accessibility"
  | "components"
  | "tokens"
  | "layout"
  | "content"
  | "export"
  | "assets"
  | "annotations"
  | "colors"
  | "typography"
  | "cleanup"
  | "data"
  | "custom"
  | "collab"
  | "draw"
  | "motion"
  | "shaders";

export interface ParamDef {
  type: "string" | "number" | "boolean" | "string[]";
  required: boolean;
  description: string;
  default?: string | number | boolean | string[];
}

/** Node properties the write journal records (and the most a built-in op may touch). */
export const JOURNALED_PROPS = [
  "name",
  "visible",
  "opacity",
  "x",
  "y",
  "width",
  "height",
  "rotation",
  "fills",
  "strokes",
  "effects",
  "characters",
  "layoutMode",
  "layoutWrap",
  "primaryAxisSizingMode",
  "counterAxisSizingMode",
  "itemSpacing",
  "paddingLeft",
  "paddingRight",
  "paddingTop",
  "paddingBottom",
  "layoutAlign",
  "layoutGrow",
  "boundVariables",
  "componentProperties",
  "strokeWeight",
  "cornerRadius",
  "complexStrokeProperties",
  "variableWidthStrokeProperties",
  "effectStyleId",
  "gridRowCount",
  "gridColumnCount",
  "gridRowGap",
  "gridColumnGap",
  "topLeftRadius",
  "topRightRadius",
  "bottomLeftRadius",
  "bottomRightRadius",
  "strokeTopWeight",
  "strokeRightWeight",
  "strokeBottomWeight",
  "strokeLeftWeight",
] as const;

/**
 * Props that hold one value for the whole node but can be mixed (per corner,
 * per side). The journal and plan fingerprints read the per-corner/per-side
 * props alongside them, so a mixed value can be restored and a human edit to
 * one corner makes a plan stale.
 */
export const COMPANION_PROPS: Readonly<
  Record<string, readonly (typeof JOURNALED_PROPS)[number][]>
> = {
  cornerRadius: ["topLeftRadius", "topRightRadius", "bottomLeftRadius", "bottomRightRadius"],
  strokeWeight: ["strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight"],
};

/**
 * How long a write waits for its version-history checkpoint before going ahead
 * without one (Ruling 30). The daemon adds the same allowance to a write's
 * dispatch timeout, so a slow save cannot eat the write's own budget.
 */
export const CHECKPOINT_WAIT_MS = 8000;

/**
 * Capability the 1.0 bridge plugin advertises in its status (Ruling 31): it
 * honours readOnly, the focus guard, plans, the journal and checkpoints.
 */
export const SAFE_WRITES_FEATURE = "safe-writes";

/** Plugin status feature: this build sends PROGRESS (when asked) and honours CANCEL. */
export const PROGRESS_FEATURE = "progress";

/** Plugin status feature: this build gates operations by editor type (`OperationManifest.editors`). */
export const EDITORS_FEATURE = "editors";

/** Node plugin data key stamped by every journaled write: JSON `{"label": string, "at": ISO-8601}`. */
export const LAST_EDITED_BY_KEY = "pluginos/lastEditedBy";

/** Root plugin data key prefix of the write journal: `pluginos/journal/<sessionId>/<n>` and `.../index`. */
export const JOURNAL_KEY_PREFIX = "pluginos/journal/";

/** A journaled property, or a structural change ("create" / "remove"). */
export type JournaledProp = (typeof JOURNALED_PROPS)[number] | "create" | "remove";

export interface OperationManifest {
  name: string;
  description: string;
  category: OperationCategory;
  params: Record<string, ParamDef>;
  returns: string;
  /** Whether the op only reads the file or can change it. Must agree with operation-kinds.ts. */
  kind: "read" | "write";
  /** Properties a write op may change. Required when `kind` is "write". */
  touches?: readonly JournaledProp[];
  /** Set to false for ops that must not be journaled themselves (revert, checkpoint). */
  journaled?: false;
  /**
   * For a write with `journaled: false`: still plan-gate it and take the
   * session checkpoint before it runs, exactly like a journaled write. Only
   * the journal entry is skipped (`ctx.journal` stays undefined).
   */
  checkpoint?: true;
  /** Editors the op runs in. Undefined means `["figma"]`. */
  editors?: EditorType[];
  /**
   * Default scope when the caller omits the `scope` param.
   * Defaults to "page" if not specified.
   * Set to "selection" for ops that should act on current selection by default (e.g. extract_css).
   */
  defaultScope?: "page" | "selection";
  /**
   * Set to false for ops that act on no nodes (journal, revert, checkpoint):
   * the dispatcher then skips the page scan and the "0 nodes" hint (Ruling 25).
   */
  nodeScope?: false;
}

/** What a write would touch, computed without mutating anything (plan-then-apply). */
export interface OperationPlan {
  nodeIds: string[];
  pageIds: string[];
  summary: string;
  sample: unknown[];
}

/** A write is bulk (planned first) above this many nodes... */
export const BULK_NODE_LIMIT = 25;
/** ...or above this many pages. */
export const BULK_PAGE_LIMIT = 1;
/** How long a plan stays applicable. */
export const PLAN_TTL_MS = 600_000;
/** Most sample items a plan returns. */
export const PLAN_SAMPLE_SIZE = 5;

/** True when a plan must be reviewed before it is applied. */
export function isBulkPlan(plan: { nodeIds: unknown[]; pageIds: unknown[] }): boolean {
  return plan.nodeIds.length > BULK_NODE_LIMIT || plan.pageIds.length > BULK_PAGE_LIMIT;
}

/**
 * The plugin's answer to a bulk write: `{ _plan }`, nothing changed.
 * `fingerprint` hashes the current values of the op's `touches` on `nodeIds`;
 * `nodeFingerprints` holds the per-node hashes so a stale apply can name the
 * nodes that changed.
 */
export interface PlanPayload extends OperationPlan {
  fingerprint: string;
  nodeFingerprints: Record<string, string>;
}

/** `params._apply` of a plan's apply call. */
export interface PlanApply {
  fingerprint: string;
  nodeFingerprints?: Record<string, string>;
}

export interface OperationExecutor<TContext = unknown> {
  manifest: OperationManifest;
  execute: (ctx: TContext) => Promise<unknown>;
  /**
   * Write ops: what `execute` would touch, without mutating. Ops that define
   * it go through the plan gate (Ruling 1: revert and checkpoint define none).
   */
  plan?: (ctx: TContext) => Promise<OperationPlan>;
}

export interface OperationResult {
  success: boolean;
  result?: unknown;
  error?: string;
  duration_ms?: number;
}
