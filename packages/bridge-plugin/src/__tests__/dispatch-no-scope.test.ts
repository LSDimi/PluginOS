import { describe, it, expect, beforeEach, vi } from "vitest";
import { installMockFigma, type MockFigma } from "./helpers/mock-figma";
import { dispatchRunOperation } from "../dispatch";
import "../operations"; // self-register all ops

// Ruling 25: ops with no node scope (journal, revert, checkpoint) skip the
// dispatcher's page scan and the "0 nodes / wrong page" hint.

let m: MockFigma;
beforeEach(() => {
  m = installMockFigma();
});

const env = { isHidden: () => false };
const session = { id: "s1", label: "Claude" };

describe("dispatch: ops without node scope", () => {
  for (const op of ["journal", "revert", "checkpoint"]) {
    it(`${op} on an empty page: no page scan, no wrong-page hint`, async () => {
      const findAll = vi.spyOn(m.page, "findAll");
      const out = await dispatchRunOperation(
        { id: "r1", type: "run_operation", operation: op, params: {}, session },
        env
      );
      expect(out.success).toBe(true);
      expect(findAll).not.toHaveBeenCalled();
      expect(String((out as any).result._hint ?? "")).not.toMatch(/0 nodes/);
    });
  }

  it("a scoped read op on an empty page still gets the hint", async () => {
    const out = await dispatchRunOperation(
      {
        id: "r2",
        type: "run_operation",
        operation: "lint_naming",
        params: { scope: "page" },
        session,
      },
      env
    );
    expect(String((out as any).result._hint ?? "")).toMatch(/0 nodes/);
  });
});
