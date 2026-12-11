/**
 * Which `run_operation` ops only read the file. Fail closed: an op that is
 * not listed here (a new, renamed or custom op) is treated as a write, so it
 * gets the write targeting rules (never guessed into another session's file).
 * The bridge plugin's tests check every registered op is in exactly one of
 * READ_ONLY_OPS / MUTATING_OPS.
 */
export const READ_ONLY_OPS: ReadonlySet<string> = new Set([
  "extract_palette",
  "find_non_style_colors",
  "check_contrast",
  "check_touch_targets",
  "list_comments",
  "find_instances",
  "analyze_overrides",
  "extract_css",
  "lint_styles",
  "lint_detached",
  "lint_naming",
  "audit_spacing",
  "list_variables",
  "export_tokens",
  "validate_ds_compliance",
  "audit_text_styles",
  "list_fonts",
  "reveal",
  "screenshot",
  "journal",
  "overview",
]);

/** Ops that change the file (some only when `dry_run` is false, see DRY_RUN_OPS). */
export const MUTATING_OPS: ReadonlySet<string> = new Set([
  "create_frame",
  "set_fills",
  "set_text",
  "move_node",
  "resize_node",
  "delete_node",
  "clone_node",
  "populate_text",
  "rename_layers",
  "reply_comment",
  "checkpoint",
  "revert",
  "remove_hidden",
  "round_values",
]);

/** Mutating ops that default to a dry run: read-only unless `dry_run: false`. */
export const DRY_RUN_OPS: ReadonlySet<string> = new Set(["remove_hidden", "round_values"]);

/** True when `run_operation name(params)` cannot change the file. */
export function isReadOnlyOperation(name: string, params?: Record<string, unknown>): boolean {
  if (READ_ONLY_OPS.has(name)) return true;
  if (DRY_RUN_OPS.has(name)) return params?.dry_run !== false;
  return false;
}
