import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import "../index"; // self-register all ops

const SESSION = { id: "s-vars", label: "Claude" };
const env = { isHidden: () => false };
let seq = 0;
let m: MockFigma;

async function run(operation: string, params: Record<string, unknown>): Promise<any> {
  const out = await dispatchRunOperation(
    { id: `r${++seq}`, type: "run_operation", operation, params, session: SESSION },
    env
  );
  if (!out.success) throw new Error(out.error);
  return out.result;
}

function installVariables(collections: any[], variables: any[]) {
  m.figma.variables = {
    async getLocalVariableCollectionsAsync() {
      return collections.filter((c) => !c.remote);
    },
    async getVariableCollectionByIdAsync(id: string) {
      return collections.find((c) => c.id === id) ?? null;
    },
    async getVariableByIdAsync(id: string) {
      return variables.find((v) => v.id === id) ?? null;
    },
  };
}

beforeEach(() => {
  m = installMockFigma();
});

describe("audit_theme_overrides", () => {
  it("explains the Enterprise requirement when there are no extended collections", async () => {
    installVariables([{ id: "c1", name: "Base", isExtension: false, modes: [] }], []);
    const out = await run("audit_theme_overrides", {});
    expect(out.collections).toEqual([]);
    expect(out._hint).toBe(
      "No extended collections in this file (extended collections need an Enterprise plan)."
    );
  });

  it("lists overrides of an extension collection", async () => {
    installVariables(
      [
        { id: "c1", name: "Base", isExtension: false, modes: [{ modeId: "m1", name: "Light" }] },
        {
          id: "c2",
          name: "Brand B",
          isExtension: true,
          parentVariableCollectionId: "c1",
          modes: [{ modeId: "m2", name: "Light B", parentModeId: "m1" }],
          variableOverrides: { v1: { m2: { r: 1, g: 0, b: 0, a: 1 } } },
        },
      ],
      [{ id: "v1", name: "color/primary" }]
    );
    const out = await run("audit_theme_overrides", {});
    expect(out.collections).toEqual([
      {
        name: "Brand B",
        parent: "Base",
        modes: ["Light B"],
        overridden: 1,
        overrides: [{ variable: "color/primary", mode: "Light B" }],
      },
    ]);
    expect(out._hint).toBeUndefined();
  });
});

describe("library_variable_coverage", () => {
  it("counts one remote binding, one local binding and one raw fill", async () => {
    installVariables(
      [
        { id: "cl", name: "Local", key: "k-local", remote: false },
        { id: "cr", name: "Colors", key: "k-lib", remote: true },
      ],
      [
        { id: "v-local", name: "gap", remote: false, variableCollectionId: "cl" },
        { id: "v-remote", name: "blue", remote: true, variableCollectionId: "cr" },
      ]
    );
    m.figma.teamLibrary = {
      async getAvailableLibraryVariableCollectionsAsync() {
        return [{ name: "Colors", key: "k-lib", libraryName: "Acme DS" }];
      },
    };
    const a = m.addNode("FRAME", {
      fills: [
        {
          type: "SOLID",
          color: { r: 0, g: 0, b: 1 },
          boundVariables: { color: { type: "VARIABLE_ALIAS", id: "v-remote" } },
        },
      ],
    });
    const b = m.addNode("FRAME", {
      fills: [],
      layoutMode: "HORIZONTAL",
      itemSpacing: 8,
      boundVariables: { itemSpacing: { type: "VARIABLE_ALIAS", id: "v-local" } },
    });
    const c = m.addNode("RECTANGLE", { fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }] });
    const out = await run("library_variable_coverage", { node_ids: [a.id, b.id, c.id] });
    expect(out.bound_library).toBe(1);
    expect(out.bound_local).toBe(1);
    expect(out.unbound).toBe(1);
    expect(out.by_library).toEqual([{ library: "Acme DS", uses: 1 }]);
    expect(typeof out.summary).toBe("string");
  });

  it("falls back to the collection key without teamLibrary", async () => {
    installVariables(
      [{ id: "cr", name: "Colors", key: "k-lib", remote: true }],
      [{ id: "v-remote", name: "blue", remote: true, variableCollectionId: "cr" }]
    );
    const a = m.addNode("FRAME", {
      fills: [],
      boundVariables: { cornerRadius: { type: "VARIABLE_ALIAS", id: "v-remote" } },
    });
    const out = await run("library_variable_coverage", { node_ids: [a.id] });
    expect(out.bound_library).toBe(1);
    expect(out.by_library).toEqual([{ library: "k-lib", uses: 1 }]);
  });

  describe("when the team library never answers (live)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("returns within 8000 ms with collection keys and a _hint", async () => {
      installVariables(
        [{ id: "cr", name: "Colors", key: "k-lib", remote: true }],
        [{ id: "v-remote", name: "blue", remote: true, variableCollectionId: "cr" }]
      );
      m.figma.teamLibrary = {
        getAvailableLibraryVariableCollectionsAsync: () => new Promise(() => {}),
      };
      const a = m.addNode("FRAME", {
        fills: [],
        boundVariables: { itemSpacing: { type: "VARIABLE_ALIAS", id: "v-remote" } },
      });
      let settled = false;
      const pending = run("library_variable_coverage", { node_ids: [a.id] }).then((r) => {
        settled = true;
        return r;
      });
      await vi.advanceTimersByTimeAsync(8000);
      expect(settled).toBe(true);
      const out = await pending;
      expect(out.bound_library).toBe(1);
      expect(out.by_library).toEqual([{ library: "k-lib", uses: 1 }]);
      expect(out._hint).toMatch(/library names/i);
    });
  });

  it("counts raw strokes, spacing and radius", async () => {
    installVariables([], []);
    const a = m.addNode("FRAME", {
      fills: [],
      strokes: [{ type: "SOLID", color: { r: 0, g: 0, b: 0 } }],
      layoutMode: "VERTICAL",
      itemSpacing: 4,
      paddingLeft: 0,
      cornerRadius: 8,
    });
    const out = await run("library_variable_coverage", { node_ids: [a.id] });
    expect(out.unbound).toBe(3);
  });
});

describe("audit_theme_overrides cap", () => {
  it("looks up names for at most 50 overrides but counts them all", async () => {
    const overrides: Record<string, any> = {};
    for (let i = 0; i < 60; i++) overrides["v" + i] = { m2: 1 };
    let lookups = 0;
    installVariables(
      [
        { id: "c1", name: "Base", isExtension: false, modes: [] },
        {
          id: "c2",
          name: "B",
          isExtension: true,
          parentVariableCollectionId: "c1",
          modes: [{ modeId: "m2", name: "M2" }],
          variableOverrides: overrides,
        },
      ],
      []
    );
    const orig = m.figma.variables.getVariableByIdAsync;
    m.figma.variables.getVariableByIdAsync = async (id: string) => {
      lookups++;
      return orig(id);
    };
    const out = await run("audit_theme_overrides", {});
    expect(out.collections[0].overridden).toBe(60);
    expect(out.collections[0].overrides).toHaveLength(50);
    expect(lookups).toBe(50);
  });
});
