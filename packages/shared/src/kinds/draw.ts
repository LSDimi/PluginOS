/** Op names of the draw group, by kind. */
export const DRAW_READ: readonly string[] = ["audit_strokes", "audit_effects"];
export const DRAW_WRITE: readonly string[] = [
  "apply_stroke_style",
  "normalize_effects",
  "create_repeat",
  "apply_pattern",
  "create_text_path",
];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const DRAW_DRY_RUN: readonly string[] = ["normalize_effects"];
