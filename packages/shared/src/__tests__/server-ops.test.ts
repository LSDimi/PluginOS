import { describe, it, expect } from "vitest";
import { SERVER_OPS, isServerOp, READ_ONLY_OPS, MUTATING_OPS } from "../index.js";

describe("SERVER_OPS", () => {
  it("names the daemon-side recipe ops with their kinds", () => {
    expect(SERVER_OPS).toEqual({
      save_recipe: "write",
      delete_recipe: "write",
      list_recipes: "read",
    });
  });

  it("never overlaps the plugin's op names", () => {
    for (const n of Object.keys(SERVER_OPS)) {
      expect(READ_ONLY_OPS.has(n) || MUTATING_OPS.has(n)).toBe(false);
    }
  });

  it("isServerOp matches only own keys", () => {
    expect(isServerOp("save_recipe")).toBe(true);
    expect(isServerOp("lint_styles")).toBe(false);
    expect(isServerOp("constructor")).toBe(false);
    expect(isServerOp("toString")).toBe(false);
  });
});
