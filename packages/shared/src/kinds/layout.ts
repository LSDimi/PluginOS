/** Op names of the layout group, by kind. Filled in by the task that adds the ops. */
export const LAYOUT_READ: readonly string[] = [];
export const LAYOUT_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const LAYOUT_DRY_RUN: readonly string[] = [];
