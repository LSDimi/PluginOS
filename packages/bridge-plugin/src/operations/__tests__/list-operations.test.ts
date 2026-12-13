import { describe, it, expect } from "vitest";
import { CATEGORY_DESCRIPTIONS } from "@pluginos/shared";
import { handleRunOperationMessage } from "../../handle-execute";
import { listOperations, listCategories } from "../index";

const env = {} as never;
const call = async (category?: string) => {
  const r = await handleRunOperationMessage(
    { id: "1", operation: "__list_operations", params: category ? { category } : {} },
    env
  );
  expect(r.success).toBe(true);
  return r.result as Record<string, any>;
};

describe("__list_operations", () => {
  it("returns categories only (no params/description per op) with total = registry size", async () => {
    const r = await call();
    const total = listOperations().length;
    expect(r.total).toBe(total);
    expect(r._hint).toBe("Call list_operations({category}) for the operations in one category.");
    expect(r.categories.length).toBeGreaterThan(0);
    expect(r.categories.reduce((n: number, c: any) => n + c.count, 0)).toBe(total);
    for (const c of r.categories) {
      expect(Object.keys(c).sort()).toEqual(["count", "description", "name"]);
      expect(c.description).toBe((CATEGORY_DESCRIPTIONS as Record<string, string>)[c.name]);
    }
    expect(JSON.stringify(r)).not.toContain('"params"');
    expect(listCategories()).toEqual(r.categories);
  });

  it("category lint returns only lint ops with params", async () => {
    const r = await call("lint");
    expect(r.operations.length).toBeGreaterThan(0);
    for (const op of r.operations) {
      expect(op.category).toBe("lint");
      expect(op.params).toBeDefined();
    }
  });

  it("category all returns every op in a compact form", async () => {
    const r = await call("all");
    expect(r.operations).toHaveLength(listOperations().length);
    expect(r.total).toBe(listOperations().length);
    for (const op of r.operations) {
      expect(Object.keys(op).sort()).toEqual(["category", "description", "name", "params"]);
      for (const v of Object.values(op.params)) expect(typeof v).toBe("string");
    }
    const lint = r.operations.find((o: any) => o.name === "lint_styles");
    expect(lint.params.scope).toMatch(/^string/);
    expect(r._hint).toContain("list_operations({category})");
  });

  it("category all fits well under the 48 KB result cap (room for recipes)", async () => {
    const r = await call("all");
    expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(36000);
  });

  it("unknown category gives unknown_category with available list", async () => {
    const r = await call("nope");
    expect(r.error).toBe("unknown_category");
    expect(r.available).toContain("lint");
    expect(r.available).toContain("all");
  });
});
