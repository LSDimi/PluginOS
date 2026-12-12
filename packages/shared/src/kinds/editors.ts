/** Op names of the editors group, by kind. Filled in by the task that adds the ops. */
export const EDITORS_READ: readonly string[] = ["audit_deck"];
export const EDITORS_WRITE: readonly string[] = ["board_to_table", "buzz_bulk_fill"];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const EDITORS_DRY_RUN: readonly string[] = [];
