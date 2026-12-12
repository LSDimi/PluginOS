/** Op names of the motion group, by kind. */
export const MOTION_READ: readonly string[] = ["audit_motion", "lint_motion", "export_motion"];
export const MOTION_WRITE: readonly string[] = [
  "apply_animation_style",
  "create_stagger",
  "set_keyframes",
];
/** Subset of _WRITE that defaults to a dry run (read-only unless `dry_run: false`). */
export const MOTION_DRY_RUN: readonly string[] = [];
