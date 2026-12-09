import { describe, it, expect } from "vitest";
import {
  READ_ONLY_OPS,
  MUTATING_OPS,
  DRY_RUN_OPS,
  isReadOnlyOperation,
} from "../operation-kinds.js";

describe("operation kinds (fail closed)", () => {
  it("read-only ops are reads", () => {
    for (const op of ["lint_styles", "check_contrast", "list_comments", "export_tokens"]) {
      expect(isReadOnlyOperation(op, {})).toBe(true);
    }
  });

  it("mutating and unknown ops are writes", () => {
    for (const op of [
      "set_text",
      "delete_node",
      "rename_layers",
      "reply_comment",
      "my_custom_op",
    ]) {
      expect(isReadOnlyOperation(op, {})).toBe(false);
    }
  });

  it("dry-run ops are reads unless dry_run is explicitly false", () => {
    for (const op of ["remove_hidden", "round_values"]) {
      expect(isReadOnlyOperation(op, {})).toBe(true);
      expect(isReadOnlyOperation(op, { dry_run: true })).toBe(true);
      expect(isReadOnlyOperation(op, { dry_run: false })).toBe(false);
    }
  });

  it("the lists do not overlap", () => {
    for (const op of READ_ONLY_OPS) expect(MUTATING_OPS.has(op)).toBe(false);
    for (const op of DRY_RUN_OPS) expect(MUTATING_OPS.has(op)).toBe(true);
    for (const op of DRY_RUN_OPS) expect(READ_ONLY_OPS.has(op)).toBe(false);
  });
});
