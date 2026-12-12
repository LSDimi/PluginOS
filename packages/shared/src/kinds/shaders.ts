/** Op names of the shaders group, by kind. Filled in by the task that adds the ops. */
export const SHADERS_READ: readonly string[] = [];
export const SHADERS_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const SHADERS_DRY_RUN: readonly string[] = [];
