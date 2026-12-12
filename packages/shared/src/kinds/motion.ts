/** Op names of the motion group, by kind. Filled in by the task that adds the ops. */
export const MOTION_READ: readonly string[] = [];
export const MOTION_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const MOTION_DRY_RUN: readonly string[] = [];
