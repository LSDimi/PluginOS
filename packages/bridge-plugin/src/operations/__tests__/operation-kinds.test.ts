import { describe, it, expect } from "vitest";
import { READ_ONLY_OPS, MUTATING_OPS } from "@pluginos/shared";
import { listOperations } from "../index";

// Every registered op must be classified, so a new op cannot silently be
// routed with read rules (server.ts treats unlisted ops as writes anyway).
describe("operation kind coverage", () => {
  it("every registered op is either read-only or mutating, never both", () => {
    const names = listOperations().map((m) => m.name);
    expect(names.length).toBeGreaterThan(0);
    const unclassified = names.filter((n) => !READ_ONLY_OPS.has(n) && !MUTATING_OPS.has(n));
    expect(unclassified).toEqual([]);
    for (const n of names) expect(READ_ONLY_OPS.has(n) && MUTATING_OPS.has(n)).toBe(false);
  });

  it("the lists name no op that is not registered", () => {
    const names = new Set(listOperations().map((m) => m.name));
    for (const n of [...READ_ONLY_OPS, ...MUTATING_OPS]) expect(names.has(n)).toBe(true);
  });
});
