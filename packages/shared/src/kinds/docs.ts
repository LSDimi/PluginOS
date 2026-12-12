/** Op names of the docs group, by kind. */
export const DOCS_READ: readonly string[] = ["export_annotations", "generate_spacing_specs"];
export const DOCS_WRITE: readonly string[] = [];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const DOCS_DRY_RUN: readonly string[] = [];
