import { describe, it, expect, beforeEach } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import "../index"; // self-register all ops

const SESSION = { id: "s-docs", label: "Claude" };
const env = { isHidden: () => false };

let m: MockFigma;
let seq = 0;

beforeEach(() => {
  m = installMockFigma();
});

async function run(operation: string, params: Record<string, unknown>): Promise<any> {
  const out = await dispatchRunOperation(
    { id: `d${++seq}`, type: "run_operation", operation, params, session: SESSION },
    env
  );
  if (!out.success) throw new Error(out.error);
  return out.result;
}

describe("export_annotations", () => {
  it("lists annotations with category and pinned property types", async () => {
    m.figma.annotations = {
      getAnnotationCategoriesAsync: async () => [{ id: "c1", label: "Dev notes" }],
    };
    const a = m.addNode("FRAME", {
      name: "Button",
      annotations: [
        { label: "Use the primary token", categoryId: "c1", properties: [{ type: "width" }] },
      ],
    });
    m.addNode("FRAME", { name: "Plain", annotations: [] });
    const b = m.addNode("TEXT", {
      name: "Title",
      annotations: [{ labelMarkdown: "**Truncate** after 2 lines" }],
    });
    const out = await run("export_annotations", { scope: "page" });
    expect(out.total).toBe(2);
    expect(out.annotations[0]).toEqual({
      nodeId: a.id,
      nodeName: "Button",
      label: "Use the primary token",
      category: "Dev notes",
      properties: ["width"],
    });
    expect(out.annotations[1]).toMatchObject({ nodeId: b.id, label: "**Truncate** after 2 lines" });
    expect(out.markdown).toBeUndefined();
  });

  it("markdown format contains each label", async () => {
    m.addNode("FRAME", { name: "A", annotations: [{ label: "First note" }] });
    m.addNode("FRAME", { name: "B", annotations: [{ label: "Second note" }] });
    const out = await run("export_annotations", { scope: "page", format: "markdown" });
    expect(out.markdown).toContain("First note");
    expect(out.markdown).toContain("Second note");
    expect(out.markdown).toContain("A");
  });
});

function child(parent: MockNode, x: number, y: number, w = 40, h = 40): MockNode {
  const c = m.addNode("RECTANGLE", { x, y, width: w, height: h });
  parent.appendChild(c);
  return c;
}

describe("export_annotations without categories API", () => {
  it("omits category", async () => {
    m.addNode("FRAME", { annotations: [{ label: "x", categoryId: "c9" }] });
    const out = await run("export_annotations", { scope: "page" });
    expect(out.annotations[0].category).toBeUndefined();
    expect(out.annotations[0].label).toBe("x");
  });
});

describe("generate_spacing_specs", () => {
  it("pairs only neighbours on the same row or column in a 2x2", async () => {
    const f = m.addNode("FRAME", { layoutMode: "NONE" });
    const a = child(f, 0, 0);
    const b = child(f, 56, 0);
    const c = child(f, 0, 56);
    const d = child(f, 56, 56);
    const out = await run("generate_spacing_specs", { node_ids: [f.id] });
    const pairs = out.specs[0].gaps.map((g: any) => g.between.join(">"));
    expect(pairs.sort()).toEqual(
      [`${a.id}>${b.id}`, `${a.id}>${c.id}`, `${b.id}>${d.id}`, `${c.id}>${d.id}`].sort()
    );
  });

  it("skips absolute children in auto layout and hints when truncated", async () => {
    const f = m.addNode("FRAME", { layoutMode: "HORIZONTAL", itemSpacing: 4 });
    const a = child(f, 0, 0);
    const abs = child(f, 500, 0);
    abs.layoutPositioning = "ABSOLUTE";
    const b = child(f, 44, 0);
    const out = await run("generate_spacing_specs", { node_ids: [f.id] });
    expect(out.specs[0].gaps).toEqual([{ between: [a.id, b.id], axis: "horizontal", px: 4 }]);
    expect(out._hint).toBeUndefined();
  });

  it("reports a 16 px gap between two children 16 px apart", async () => {
    const f = m.addNode("FRAME", { name: "Row", layoutMode: "NONE" });
    const a = child(f, 0, 0);
    const b = child(f, 56, 0);
    const out = await run("generate_spacing_specs", { node_ids: [f.id] });
    expect(out.specs).toHaveLength(1);
    expect(out.specs[0].nodeName).toBe("Row");
    expect(out.specs[0].gaps).toEqual([{ between: [a.id, b.id], axis: "horizontal", px: 16 }]);
    expect(out.specs[0].padding).toBeUndefined();
    expect(out.specs[0].measurements).toBe(0);
  });

  it("includes auto-layout padding, item spacing and existing measurements", async () => {
    const f = m.addNode("FRAME", {
      name: "Stack",
      layoutMode: "VERTICAL",
      paddingTop: 8,
      paddingRight: 12,
      paddingBottom: 8,
      paddingLeft: 12,
      itemSpacing: 10,
    });
    const a = child(f, 12, 8, 40, 20);
    const b = child(f, 12, 38, 40, 20);
    m.page.getMeasurementsForNode = () => [{ id: "m1" }, { id: "m2" }];
    const out = await run("generate_spacing_specs", { node_ids: [f.id], format: "markdown" });
    const spec = out.specs[0];
    expect(spec.padding).toEqual({ top: 8, right: 12, bottom: 8, left: 12 });
    expect(spec.item_spacing).toBe(10);
    expect(spec.gaps).toEqual([{ between: [a.id, b.id], axis: "vertical", px: 10 }]);
    expect(spec.measurements).toBe(2);
    expect(out.markdown).toContain("Stack");
    expect(out.markdown).toContain("10");
  });
});
