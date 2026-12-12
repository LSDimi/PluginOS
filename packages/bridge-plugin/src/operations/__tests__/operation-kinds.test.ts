import { describe, it, expect } from "vitest";
import {
  READ_ONLY_OPS,
  MUTATING_OPS,
  JOURNALED_PROPS,
  isReadOnlyOperation,
} from "@pluginos/shared";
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

  it("manifest.kind agrees with operation-kinds.ts", () => {
    for (const m of listOperations()) {
      const expected = isReadOnlyOperation(m.name, { dry_run: false }) ? "read" : "write";
      expect(m.kind, m.name).toBe(expected);
    }
  });

  it("every write op declares non-empty touches from the journaled set", () => {
    const allowed = new Set<string>([...JOURNALED_PROPS, "create", "remove"]);
    for (const m of listOperations().filter((x) => x.kind === "write")) {
      // Ruling 23: revert is journaled:false but documents what it writes.
      if (m.name === "revert") {
        expect(m.touches, m.name).toEqual([...JOURNALED_PROPS, "remove"]);
        continue;
      }
      if (m.journaled === false) {
        expect(m.touches, m.name).toEqual([]);
        continue;
      }
      expect(m.touches?.length ?? 0, m.name).toBeGreaterThan(0);
      for (const t of m.touches!) expect(allowed.has(t), `${m.name}:${t}`).toBe(true);
    }
  });

  it("checkpoint: true is only set on writes with journaled: false and no touches", () => {
    for (const m of listOperations().filter((x) => x.checkpoint !== undefined)) {
      expect(m.checkpoint, m.name).toBe(true);
      expect(m.kind, m.name).toBe("write");
      expect(m.journaled, m.name).toBe(false);
      expect(m.touches, m.name).toEqual([]);
    }
  });
});
