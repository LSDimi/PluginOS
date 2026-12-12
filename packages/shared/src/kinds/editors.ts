/** Op names of the editors group, by kind. Filled in by the task that adds the ops. */
export const EDITORS_READ: readonly string[] = [];
export const EDITORS_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const EDITORS_DRY_RUN: readonly string[] = [];
