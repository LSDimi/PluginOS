/** Op names of the layout group, by kind. */
export const LAYOUT_READ: readonly string[] = ["audit_grid_layouts", "audit_slots"];
export const LAYOUT_WRITE: readonly string[] = ["convert_to_grid", "fill_slot"];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const LAYOUT_DRY_RUN: readonly string[] = [];
