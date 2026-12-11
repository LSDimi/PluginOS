import { describe, it, expect, vi } from "vitest";
import { getOperation } from "../index";
import { READ_ONLY_OPS } from "@pluginos/shared";

function makePage(id: string, name: string, kinds: string[]) {
  const children = kinds.map((type, i) => ({ id: `${id}:${i}`, type, name: `${type}${i}` }));
  const page: any = {
    id,
    name,
    type: "PAGE",
    children,
    loaded: false,
    loadAsync: vi.fn(async () => {
      page.loaded = true;
    }),
    findAllWithCriteria: vi.fn(({ types }: { types: string[] }) => {
      if (!page.loaded) throw new Error("page not loaded");
      return children.filter((c) => types.includes(c.type));
    }),
  };
  return page;
}

function makeFigma(pages: any[]) {
  const root: any = { id: "0:0", name: "My file", children: pages };
  return {
    mixed: Symbol("m"),
    editorType: "figma",
    root,
    currentPage: pages[0],
    loadAllPagesAsync: vi.fn(),
    getNodeByIdAsync: vi.fn(async () => root),
    getLocalPaintStylesAsync: async () => [{}, {}],
    getLocalTextStylesAsync: async () => [{}],
    getLocalEffectStylesAsync: async () => [
      { effects: [{ type: "DROP_SHADOW" }] },
      { effects: [{ type: "LAYER_BLUR" }] },
      { effects: [{ type: "BACKGROUND_BLUR" }, { type: "DROP_SHADOW" }] },
    ],
    getLocalGridStylesAsync: async () => [],
    variables: {
      getLocalVariableCollectionsAsync: async () => [
        { name: "Colors", modes: [{ name: "Light" }, { name: "Dark" }], variableIds: ["a", "b"] },
      ],
    },
  } as any;
}

const run = (figma: any, params: Record<string, unknown> = {}, extra: any = {}) => {
  (globalThis as any).figma = figma;
  return getOperation("overview")!.execute({
    nodes: [],
    params,
    MAX_RESULTS: 200,
    figma,
    progress: () => {},
    isCancelled: () => false,
    ...extra,
  } as any) as Promise<any>;
};

const threePages = () => [
  makePage("0:1", "Cover", ["FRAME", "TEXT", "COMPONENT"]),
  makePage("0:2", "Library", ["COMPONENT_SET", "COMPONENT", "COMPONENT", "FRAME"]),
  makePage("0:3", "Empty", []),
];

describe("overview op", () => {
  it("is registered, read-only, no node scope", () => {
    const op = getOperation("overview")!;
    expect(op.manifest.kind).toBe("read");
    expect(op.manifest.nodeScope).toBe(false);
    expect(READ_ONLY_OPS.has("overview")).toBe(true);
  });

  it("counts pages, components, variables and styles", async () => {
    const figma = makeFigma(threePages());
    const r = await run(figma);
    expect(r.editor_type).toBe("figma");
    expect(r.file_name).toBe("My file");
    expect(r.current_page).toBe("Cover");
    expect(r.pages).toEqual([
      { id: "0:1", name: "Cover", top_level: 3, frames: 1, components: 1, component_sets: 0 },
      { id: "0:2", name: "Library", top_level: 4, frames: 1, components: 2, component_sets: 1 },
      { id: "0:3", name: "Empty", top_level: 0, frames: 0, components: 0, component_sets: 0 },
    ]);
    expect(r.variables).toEqual({
      collections: [{ name: "Colors", modes: ["Light", "Dark"], count: 2 }],
    });
    expect(r.styles).toEqual({ paint: 2, text: 1, effect: 3, grid: 0, effect_blur: 2 });
    expect(r.partial).toBeUndefined();
    expect(r._next_hints).toEqual(["validate_ds_compliance", "list_variables"]);
  });

  it("never calls loadAllPagesAsync and loads each page", async () => {
    const pages = threePages();
    const figma = makeFigma(pages);
    await run(figma);
    expect(figma.loadAllPagesAsync).not.toHaveBeenCalled();
    for (const p of pages) expect(p.loadAsync).toHaveBeenCalledTimes(1);
  });

  it("pages budget: a zero budget stops after the first page with next_offset 1", async () => {
    const figma = makeFigma(threePages());
    const r = await run(figma, { scan_budget_ms: 0 });
    expect(r.partial).toBe(true);
    expect(r.next_offset).toBe(1);
    expect(r.scanned).toBe(1);
    expect(r.total).toBe(3);
    expect(r.pages.map((p: any) => p.name)).toEqual(["Cover"]);
    const r2 = await run(figma, { start: 1, scan_budget_ms: 0 });
    expect(r2.pages.map((p: any) => p.name)).toEqual(["Library"]);
    expect(r2.next_offset).toBe(2);
  });

  it("partial hint speaks of pages, without node-scope advice", async () => {
    const r = await run(makeFigma(threePages()), { scan_budget_ms: 0 });
    expect(r._hint).toMatch(
      /^Scan stopped at 1\/3 pages after \d+\.\ds\. Re-run with start: 1 to continue\.$/
    );
    expect(r._hint).not.toMatch(/scope|node_id/);
  });

  it("start is described as a page index", () => {
    const d = getOperation("overview")!.manifest.params.start!.description;
    expect(d).toMatch(/page index/);
    expect(d).not.toMatch(/node index/);
  });

  it("does not move the user's page", async () => {
    const figma = makeFigma(threePages());
    figma.setCurrentPageAsync = vi.fn();
    await run(figma);
    expect(figma.setCurrentPageAsync).not.toHaveBeenCalled();
    expect(figma.currentPage.name).toBe("Cover");
  });
});
