/** Op names of the variables group, by kind. */
export const VARIABLES_READ: readonly string[] = [
  "audit_theme_overrides",
  "library_variable_coverage",
];
export const VARIABLES_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const VARIABLES_DRY_RUN: readonly string[] = [];
