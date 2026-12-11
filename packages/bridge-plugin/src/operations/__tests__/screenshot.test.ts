import { describe, it, expect, beforeEach, vi } from "vitest";
import { createOperationContextAsync } from "../context";
import { getOperation } from "../index";

let page: any;
let figma: any;
let node: any;

beforeEach(() => {
  page = { id: "0:1", type: "PAGE", name: "A", selection: [], parent: null, loadAsync: vi.fn() };
  node = {
    id: "1:1",
    type: "FRAME",
    name: "Hero",
    width: 1600,
    height: 400,
    parent: page,
    exportAsync: vi.fn(async () => new Uint8Array([1, 2, 3, 4])),
  };
  figma = {
    root: { name: "f" },
    currentPage: page,
    base64Encode: vi.fn((b: Uint8Array) => Buffer.from(b).toString("base64")),
    setCurrentPageAsync: vi.fn(),
    loadAllPagesAsync: vi.fn(),
    viewport: {},
    getNodeByIdAsync: async (id: string) => (id === node.id ? node : null),
  };
  (globalThis as any).figma = figma;
});

async function run(params: Record<string, unknown>, imagesSupported = true) {
  const op = getOperation("screenshot")!;
  const ctx = await createOperationContextAsync(params, "selection", { imagesSupported });
  return op.execute(ctx) as Promise<any>;
}

describe("screenshot", () => {
  it("is a read op without node scope", () => {
    const m = getOperation("screenshot")!.manifest;
    expect(m.kind).toBe("read");
    expect(m.nodeScope).toBe(false);
  });

  it("exports at long side <= max_size (wide node -> WIDTH 800)", async () => {
    const r = await run({ node_id: "1:1" });
    expect(node.exportAsync).toHaveBeenCalledWith({
      format: "PNG",
      constraint: { type: "WIDTH", value: 800 },
    });
    expect(r._image).toEqual({ data: "AQIDBA==", mimeType: "image/png" });
    expect(r).toMatchObject({ node_id: "1:1", name: "Hero", width: 1600, height: 400, bytes: 4 });
  });

  it("uses HEIGHT for a tall node and clamps max_size", async () => {
    node.width = 400;
    node.height = 1600;
    await run({ node_id: "1:1", max_size: 5000 });
    expect(node.exportAsync).toHaveBeenCalledWith({
      format: "PNG",
      constraint: { type: "HEIGHT", value: 1600 },
    });
  });

  it("loads the node's own page first and never moves the user", async () => {
    await run({ node_id: "1:1" });
    expect(page.loadAsync).toHaveBeenCalledTimes(1);
    expect(page.loadAsync.mock.invocationCallOrder[0]).toBeLessThan(
      node.exportAsync.mock.invocationCallOrder[0]
    );
    expect(figma.loadAllPagesAsync).not.toHaveBeenCalled();
    expect(figma.setCurrentPageAsync).not.toHaveBeenCalled();
    expect(page.selection).toEqual([]);
  });

  it("falls back to the first selected node", async () => {
    page.selection = [node];
    const r = await run({});
    expect(r.node_id).toBe("1:1");
  });

  it("no node_id and no selection -> no_target", async () => {
    const r = await run({});
    expect(r).toEqual({
      error: "no_target",
      _hint: "Pass node_id, or ask the user to select a layer.",
    });
  });

  it("zero-size node -> empty_node", async () => {
    node.width = 0;
    const r = await run({ node_id: "1:1" });
    expect(r.error).toBe("empty_node");
    expect(node.exportAsync).not.toHaveBeenCalled();
  });

  it("base64-encodes in chunks of 0x8000 bytes", async () => {
    node.exportAsync = vi.fn(async () => new Uint8Array(0x8000 * 2 + 5));
    await run({ node_id: "1:1" });
    expect(figma.base64Encode).toHaveBeenCalledTimes(3);
  });

  it("an old daemon (no image support) gets daemon_too_old, never base64 text", async () => {
    const r = await run({ node_id: "1:1" }, false);
    expect(r).toEqual({
      error: "daemon_too_old",
      _hint: "Update PluginOS: run npx pluginos doctor.",
    });
    expect(node.exportAsync).not.toHaveBeenCalled();
  });

  it("unknown node_id -> coded not_found", async () => {
    const r = await run({ node_id: "9:9" });
    expect(r.error).toBe("not_found");
    expect(r._hint).toContain("9:9");
  });

  it("a page or the document -> not_exportable", async () => {
    page.selection = [{ id: "0:1", type: "PAGE", name: "A", parent: null }];
    const r = await run({});
    expect(r).toEqual({
      error: "not_exportable",
      _hint: "Pass a layer, not a page or the document.",
    });
  });

  it("never upscales a small node", async () => {
    node.width = 120.4;
    node.height = 50;
    await run({ node_id: "1:1" });
    expect(node.exportAsync).toHaveBeenCalledWith({
      format: "PNG",
      constraint: { type: "WIDTH", value: 121 },
    });
  });

  it("measures the node only after its page is loaded", async () => {
    let loaded = false;
    page.loadAsync = vi.fn(async () => {
      loaded = true;
    });
    Object.defineProperty(node, "width", { get: () => (loaded ? 300 : 0) });
    Object.defineProperty(node, "height", { get: () => (loaded ? 200 : 0) });
    const r = await run({ node_id: "1:1" });
    expect(r.error).toBeUndefined();
    expect(r).toMatchObject({ width: 300, height: 200 });
  });
});
