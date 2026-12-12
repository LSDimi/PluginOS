/** Op names of the variables group, by kind. Filled in by the task that adds the ops. */
export const VARIABLES_READ: readonly string[] = [];
export const VARIABLES_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const VARIABLES_DRY_RUN: readonly string[] = [];
