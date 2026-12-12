/** Op names of the draw group, by kind. Filled in by the task that adds the ops. */
export const DRAW_READ: readonly string[] = [];
export const DRAW_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const DRAW_DRY_RUN: readonly string[] = [];
