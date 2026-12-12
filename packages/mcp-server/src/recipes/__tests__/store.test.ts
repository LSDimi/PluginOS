import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  saveRecipe,
  getRecipe,
  listRecipes,
  deleteRecipe,
  recipesDir,
  RecipeError,
} from "../store.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pluginos-recipes-"));
  vi.stubEnv("PLUGINOS_STATE_DIR", dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const base = {
  name: "count_frames",
  description: "Count frames on the page",
  kind: "read" as const,
  code: "return figma.currentPage.findAll((n) => n.type === 'FRAME').length;",
  savedBy: "Test client",
};

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(RecipeError);
    return (err as RecipeError).code;
  }
  return undefined;
}

describe("recipe store", () => {
  it("round-trips a saved recipe", () => {
    saveRecipe({ ...base, params_schema: '{"n":"number"}', timeout_ms: 9000 });
    const r = getRecipe("count_frames");
    expect(r).toMatchObject({
      name: "count_frames",
      description: "Count frames on the page",
      kind: "read",
      params_schema: '{"n":"number"}',
      timeout_ms: 9000,
      code: base.code,
      savedBy: "Test client",
    });
    expect(listRecipes().map((m) => m.name)).toEqual(["count_frames"]);
    expect(listRecipes()[0]).not.toHaveProperty("code");
  });

  it("writes <name>.js and <name>.json under PLUGINOS_STATE_DIR/v1/recipes", () => {
    saveRecipe(base);
    expect(recipesDir()).toBe(join(dir, "v1", "recipes"));
    expect(readdirSync(join(dir, "v1", "recipes")).sort()).toEqual([
      "count_frames.js",
      "count_frames.json",
    ]);
  });

  it("rejects built-in and server op names with name_taken", () => {
    expect(codeOf(() => saveRecipe({ ...base, name: "lint_styles" }))).toBe("name_taken");
    expect(codeOf(() => saveRecipe({ ...base, name: "save_recipe" }))).toBe("name_taken");
    expect(codeOf(() => saveRecipe({ ...base, name: "list_recipes" }))).toBe("name_taken");
  });

  it("rejects path characters and bad names with invalid_name", () => {
    for (const name of ["../x", "A", "ab", "x/y", "Count", "1abc", "a".repeat(41)]) {
      expect(
        codeOf(() => saveRecipe({ ...base, name })),
        name
      ).toBe("invalid_name");
    }
    expect(existsSync(join(dir, "v1", "x.js"))).toBe(false);
  });

  it("rejects code over 65536 bytes with too_large", () => {
    expect(codeOf(() => saveRecipe({ ...base, code: "x".repeat(70000) }))).toBe("too_large");
    expect(getRecipe("count_frames")).toBeNull();
  });

  it("rejects code with lint errors with lint_failed and the messages", () => {
    let err: RecipeError | undefined;
    try {
      saveRecipe({ ...base, code: "figma.notify('hi');" });
    } catch (e) {
      err = e as RecipeError;
    }
    expect(err?.code).toBe("lint_failed");
    expect(err?.messages?.join(" ")).toMatch(/figma\.notify/);
    expect(getRecipe("count_frames")).toBeNull();
  });

  it("rejects a kind other than read or write", () => {
    expect(codeOf(() => saveRecipe({ ...base, kind: "delete" as never }))).toBe("invalid_param");
  });

  it("overwrites a recipe saved again under the same name", () => {
    saveRecipe(base);
    saveRecipe({ ...base, description: "v2", kind: "write" });
    expect(getRecipe("count_frames")).toMatchObject({ description: "v2", kind: "write" });
    expect(listRecipes()).toHaveLength(1);
  });

  it("deletes both files and reports whether it existed", () => {
    saveRecipe(base);
    expect(deleteRecipe("count_frames")).toBe(true);
    expect(readdirSync(recipesDir())).toEqual([]);
    expect(deleteRecipe("count_frames")).toBe(false);
    expect(deleteRecipe("../x")).toBe(false);
  });

  it("returns null for unknown or invalid names and an empty list without a dir", () => {
    expect(getRecipe("nope_nope")).toBeNull();
    expect(getRecipe("../../etc/passwd")).toBeNull();
    expect(listRecipes()).toEqual([]);
  });
});
