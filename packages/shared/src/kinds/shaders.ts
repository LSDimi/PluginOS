/** Op names of the shaders group, by kind. */
export const SHADERS_READ: readonly string[] = ["list_shaders", "audit_shader_usage"];
export const SHADERS_WRITE: readonly string[] = ["apply_shader"];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const SHADERS_DRY_RUN: readonly string[] = [];
