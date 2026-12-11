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
  | "collab";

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
] as const;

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
   * Default scope when the caller omits the `scope` param.
   * Defaults to "page" if not specified.
   * Set to "selection" for ops that should act on current selection by default (e.g. extract_css).
   */
  defaultScope?: "page" | "selection";
}

export interface OperationExecutor<TContext = unknown> {
  manifest: OperationManifest;
  execute: (ctx: TContext) => Promise<unknown>;
}

export interface OperationResult {
  success: boolean;
  result?: unknown;
  error?: string;
  duration_ms?: number;
}
