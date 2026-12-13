import { describe, it, expect } from "vitest";
import { getOperation } from "../registry";
import "../index";

function container(id: string, type = "FRAME"): any {
  const c: any = { id, type, name: id, children: [] as any[] };
  c.appendChild = (n: any) => {
    if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1);
    c.children.push(n);
    n.parent = c;
  };
  c.insertChild = (i: number, n: any) => {
    if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1);
    c.children.splice(i, 0, n);
    n.parent = c;
  };
  return c;
}

function setup() {
  const page = container("0:1", "PAGE");
  const section = container("1:1", "SECTION");
  page.appendChild(section);
  const src: any = { id: "2:1", type: "RECTANGLE", name: "Card", x: 10, y: 20 };
  section.appendChild(src);
  const sibling: any = { id: "2:2", type: "RECTANGLE", name: "Other", x: 0, y: 0 };
  section.appendChild(sibling);
  let n = 0;
  src.clone = () => {
    const c: any = { ...src, id: `9:${++n}`, parent: undefined };
    page.appendChild(c); // Figma puts a clone on the current page
    return c;
  };
  const nodes: Record<string, any> = { "0:1": page, "1:1": section, "2:1": src, "2:2": sibling };
  const figma: any = {
    currentPage: page,
    getNodeByIdAsync: async (id: string) => nodes[id] ?? null,
    createFrame: () => {
      const f = container(`8:${++n}`);
      Object.assign(f, { x: 0, y: 0, width: 100, height: 100 });
      f.resize = (w: number, h: number) => Object.assign(f, { width: w, height: h });
      page.appendChild(f);
      return f;
    },
  };
  const ctx = (params: Record<string, unknown>): any => ({
    params,
    figma,
    nodes: [],
    missing: [],
    hexToRgb: () => ({ r: 0, g: 0, b: 0 }),
    MAX_RESULTS: 200,
  });
  return { page, section, src, sibling, ctx };
}

describe("clone_node keeps the copy next to its source", () => {
  it("puts the clone in the source's parent, right after it", async () => {
    const { section, page, ctx } = setup();
    const r: any = await getOperation("clone_node")!.execute(ctx({ node_id: "2:1" }));
    expect(section.children.map((c: any) => c.id)).toEqual(["2:1", r.cloneId, "2:2"]);
    expect(page.children.map((c: any) => c.id)).toEqual(["1:1"]);
  });

  it("parent_id puts the clone in another container", async () => {
    const { page, ctx } = setup();
    const r: any = await getOperation("clone_node")!.execute(
      ctx({ node_id: "2:1", parent_id: "0:1" })
    );
    expect(page.children.map((c: any) => c.id)).toContain(r.cloneId);
  });
});

describe("clone_node at the page's top level", () => {
  it("a top-level source's copy goes right after it on the page", async () => {
    const { page, ctx } = setup();
    const top: any = { id: "3:1", type: "FRAME", name: "Top", x: 0, y: 0 };
    page.insertChild(0, top);
    top.clone = () => {
      const c: any = { ...top, id: "9:99", parent: undefined };
      page.appendChild(c);
      return c;
    };
    const c = ctx({ node_id: "3:1" });
    c.figma.getNodeByIdAsync = async (id: string) => (id === "3:1" ? top : null);
    await getOperation("clone_node")!.execute(c);
    expect(page.children.map((n: any) => n.id)).toEqual(["3:1", "9:99", "1:1"]);
  });
});

describe("create_frame parent_id", () => {
  it("the document itself is invalid_parent and creates nothing", async () => {
    const { page, ctx } = setup();
    const doc = container("0:0", "DOCUMENT");
    const c = ctx({ name: "New", parent_id: "0:0" });
    c.figma.getNodeByIdAsync = async (id: string) => (id === "0:0" ? doc : null);
    const r: any = await getOperation("create_frame")!.execute(c);
    expect(r.error).toBe("invalid_parent");
    expect(page.children.map((n: any) => n.id)).toEqual(["1:1"]);
  });

  it("a container inside an instance is invalid_parent and creates nothing", async () => {
    const { page, ctx } = setup();
    const inst = container("7:1", "INSTANCE");
    const inner = container("7:2");
    inst.appendChild(inner);
    const c = ctx({ name: "New", parent_id: "7:2" });
    c.figma.getNodeByIdAsync = async (id: string) => (id === "7:2" ? inner : null);
    const r: any = await getOperation("create_frame")!.execute(c);
    expect(r.error).toBe("invalid_parent");
    expect(page.children.map((n: any) => n.id)).toEqual(["1:1"]);
  });

  it("creates the frame inside the given container", async () => {
    const { section, page, ctx } = setup();
    const r: any = await getOperation("create_frame")!.execute(
      ctx({ name: "New", parent_id: "1:1" })
    );
    expect(section.children.map((c: any) => c.id)).toContain(r.nodeId);
    expect(page.children.map((c: any) => c.id)).toEqual(["1:1"]);
  });

  it("a parent that cannot hold children is an error and creates nothing", async () => {
    const { page, ctx } = setup();
    const r: any = await getOperation("create_frame")!.execute(
      ctx({ name: "New", parent_id: "2:1" })
    );
    expect(r.error).toBe("invalid_parent");
    expect(page.children.map((c: any) => c.id)).toEqual(["1:1"]);
  });

  it("without parent_id it lands on the current page as before", async () => {
    const { page, ctx } = setup();
    const r: any = await getOperation("create_frame")!.execute(ctx({ name: "New" }));
    expect(page.children.map((c: any) => c.id)).toContain(r.nodeId);
  });
});
