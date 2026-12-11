import { describe, it, expect, beforeEach, vi } from "vitest";
import { createOperationContextAsync } from "../context";
import { getOperation } from "../index";

const pageA: any = { id: "0:1", type: "PAGE", name: "A", selection: [], parent: null };
const pageB: any = { id: "0:2", type: "PAGE", name: "B", selection: [], parent: null };
const frame: any = { id: "2:1", type: "FRAME", name: "F", parent: pageB };
const child: any = { id: "2:2", type: "RECTANGLE", name: "R", parent: frame };
const nodes: Record<string, any> = { "2:1": frame, "2:2": child };

let figma: any;

beforeEach(() => {
  pageA.selection = [];
  pageB.selection = [];
  figma = {
    root: { name: "My file" },
    currentPage: pageA,
    viewport: { scrollAndZoomIntoView: vi.fn() },
    setCurrentPageAsync: vi.fn(async (p: any) => {
      figma.currentPage = p;
    }),
    getNodeByIdAsync: async (id: string) => nodes[id] ?? null,
  };
  (globalThis as any).figma = figma;
});

async function run(params: Record<string, unknown>) {
  const op = getOperation("reveal")!;
  const ctx = await createOperationContextAsync(params);
  return op.execute(ctx);
}

describe("reveal", () => {
  it("is a read op", () => {
    expect(getOperation("reveal")!.manifest.kind).toBe("read");
  });

  it("switches to the nodes' page, selects them and scrolls them into view", async () => {
    const r = await run({ node_ids: ["2:1", "2:2"] });
    expect(figma.setCurrentPageAsync).toHaveBeenCalledTimes(1);
    expect(figma.setCurrentPageAsync).toHaveBeenCalledWith(pageB);
    expect(pageB.selection).toEqual([frame, child]);
    expect(figma.viewport.scrollAndZoomIntoView).toHaveBeenCalledWith([frame, child]);
    expect(r).toEqual({ revealed: 2, page: "B" });
  });

  it("does not switch page when already on it", async () => {
    figma.currentPage = pageB;
    await run({ node_ids: ["2:1"] });
    expect(figma.setCurrentPageAsync).not.toHaveBeenCalled();
    expect(pageB.selection).toEqual([frame]);
  });

  it("all ids unknown: error and no page change", async () => {
    const r: any = await run({ node_ids: ["9:9"] });
    expect(r.error).toBeDefined();
    expect(figma.setCurrentPageAsync).not.toHaveBeenCalled();
    expect(figma.viewport.scrollAndZoomIntoView).not.toHaveBeenCalled();
    expect(pageA.selection).toEqual([]);
  });
});
