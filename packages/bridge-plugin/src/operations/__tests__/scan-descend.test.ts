import { describe, it, expect, beforeEach } from "vitest";
import { createOperationContextAsync } from "../context";

function node(id: string, children: any[] = []): any {
  const n: any = { id, name: id, type: children.length ? "FRAME" : "RECTANGLE", children };
  n.findAll = (pred?: (x: any) => boolean) => {
    const out: any[] = [];
    const walk = (k: any) => {
      for (const c of k.children ?? []) {
        if (!pred || pred(c)) out.push(c);
        walk(c);
      }
    };
    walk(n);
    return out;
  };
  return n;
}

const leaf = node("1:3");
const inner = node("1:2", [leaf]);
const frame = node("1:1", [inner, node("1:4")]);
const all: Record<string, any> = { "1:1": frame, "1:2": inner, "1:3": leaf };

beforeEach(() => {
  (globalThis as any).figma = {
    root: { name: "File" },
    currentPage: { selection: [frame], findAll: () => [frame, inner, leaf] },
    getNodeByIdAsync: async (id: string) => all[id] ?? null,
  };
});

describe("scan ops include children of the targeted nodes", () => {
  it("node_ids: a frame and every node inside it", async () => {
    const ctx = await createOperationContextAsync({ node_ids: ["1:1"] }, "selection", {
      opName: "lint_styles",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:1", "1:2", "1:3", "1:4"]);
  });

  it("selection: the selected frame and its subtree", async () => {
    const ctx = await createOperationContextAsync({ scope: "selection" }, "selection", {
      opName: "check_contrast",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:1", "1:2", "1:3", "1:4"]);
  });

  it("overlapping targets are listed once", async () => {
    const ctx = await createOperationContextAsync({ node_ids: ["1:2", "1:1"] }, "selection", {
      opName: "audit_slots",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:2", "1:3", "1:1", "1:4"]);
  });

  it("list_fonts and extract_palette also read inside the targets", async () => {
    for (const op of ["list_fonts", "extract_palette"]) {
      const ctx = await createOperationContextAsync({ node_ids: ["1:1"] }, "page", { opName: op });
      expect(ctx.nodes.map((n) => n.id)).toEqual(["1:1", "1:2", "1:3", "1:4"]);
    }
  });

  it("extract_css reads exactly the given node", async () => {
    const ctx = await createOperationContextAsync({ node_ids: ["1:1"] }, "selection", {
      opName: "extract_css",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:1"]);
  });

  it("loads another page before reading inside a node on it", async () => {
    let loaded = false;
    const other: any = { id: "0:9", type: "PAGE", loadAsync: async () => (loaded = true) };
    const far = node("5:1", [node("5:2")]);
    far.parent = other;
    const walk = far.findAll;
    far.findAll = () => {
      if (!loaded) throw new Error("The node has not been explicitly loaded");
      return walk();
    };
    all["5:1"] = far;
    const ctx = await createOperationContextAsync({ node_ids: ["5:1"] }, "selection", {
      opName: "lint_styles",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["5:1", "5:2"]);
  });

  it("a node whose contents cannot be read is still checked itself", async () => {
    const odd = node("6:1", [node("6:2")]);
    odd.findAll = () => {
      throw new Error("nope");
    };
    all["6:1"] = odd;
    const ctx = await createOperationContextAsync({ node_ids: ["6:1"] }, "selection", {
      opName: "lint_styles",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["6:1"]);
  });

  it("write ops still act on exactly the given nodes", async () => {
    const ctx = await createOperationContextAsync({ node_ids: ["1:1"] }, "selection", {
      opName: "set_fills",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:1"]);
  });

  it("page scope is not expanded twice", async () => {
    const ctx = await createOperationContextAsync({ scope: "page", confirm: true }, "page", {
      opName: "lint_styles",
    });
    expect(ctx.nodes.map((n) => n.id)).toEqual(["1:1", "1:2", "1:3"]);
  });
});
