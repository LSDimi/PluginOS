// Task 6: the plugin runs in FigJam, Slides and Buzz. Operations list and run
// only in the editors their manifest names (default: Figma design only).
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EDITORS_FEATURE } from "@pluginos/shared";
import { installMockFigma, type MockFigma } from "./helpers/mock-figma";
import { dispatchRunOperation } from "../dispatch";
import { handleRunOperationMessage } from "../handle-execute";
import { getOperation, listCategories, listOperations } from "../operations";
import { createStatusReporter } from "../status";
import { createOperationContextAsync } from "../operations/context";

const SESSION = { id: "s-editors", label: "Claude" };
const env = { isHidden: () => false };
let seq = 0;

function msg(operation: string, params: Record<string, unknown> = {}) {
  return { id: `e${++seq}`, type: "run_operation", operation, params, session: SESSION };
}

async function listAll(): Promise<string[]> {
  const r = await handleRunOperationMessage(
    { id: "l", operation: "__list_operations", params: { category: "all" } },
    env
  );
  expect(r.success).toBe(true);
  return (r.result as any).operations.map((o: any) => o.name);
}

let m: MockFigma;
beforeEach(() => {
  m = installMockFigma();
});

describe("list_operations by editor", () => {
  it("in FigJam lists overview and board_to_table, not lint_styles", async () => {
    m.figma.editorType = "figjam";
    const names = await listAll();
    expect(names).toContain("overview");
    expect(names).toContain("board_to_table");
    expect(names).not.toContain("lint_styles");
  });

  it("in Figma design lists lint_styles, not board_to_table", async () => {
    m.figma.editorType = "figma";
    const names = await listAll();
    expect(names).toContain("lint_styles");
    expect(names).not.toContain("board_to_table");
  });

  it("the category summary counts only the editor's ops", async () => {
    m.figma.editorType = "slides";
    const r = await handleRunOperationMessage(
      { id: "c", operation: "__list_operations", params: {} },
      env
    );
    const res = r.result as any;
    expect(res.total).toBe(listOperations(undefined, "slides").length);
    expect(res.categories).toEqual(listCategories("slides"));
    expect(res.categories.reduce((n: number, c: any) => n + c.count, 0)).toBe(res.total);
    // lint holds overview (all editors) but not lint_styles (Figma only).
    const lint = await handleRunOperationMessage(
      { id: "c2", operation: "__list_operations", params: { category: "lint" } },
      env
    );
    const lintNames = (lint.result as any).operations.map((o: any) => o.name);
    expect(lintNames).toContain("overview");
    expect(lintNames).not.toContain("lint_styles");
  });

  it("an op without editors is Figma-only; editors: ALL lists everywhere", () => {
    for (const editor of ["figma", "figjam", "slides", "buzz"] as const) {
      const names = listOperations(undefined, editor).map((o) => o.name);
      expect(names).toContain("overview");
      expect(names).toContain("revert");
    }
    expect(listOperations(undefined, "buzz").map((o) => o.name)).not.toContain("extract_css");
    expect(listOperations(undefined, "figma").map((o) => o.name)).toContain("extract_css");
    // No editor given (sync-ops, tests): every op.
    expect(listOperations().length).toBeGreaterThan(listOperations(undefined, "figjam").length);
  });
});

describe("run_operation editor gate", () => {
  it("lint_styles in FigJam returns unsupported_editor and never runs the op", async () => {
    m.figma.editorType = "figjam";
    const op = getOperation("lint_styles")!;
    const spy = vi.spyOn(op, "execute");
    const findAll = vi.fn(() => []);
    m.page.findAll = findAll;
    const out = await dispatchRunOperation(msg("lint_styles", { scope: "page" }), env);
    expect(out.success).toBe(true);
    const r = out.result as any;
    expect(r.error).toBe("unsupported_editor");
    expect(r.op).toBe("lint_styles");
    expect(r.editor).toBe("figjam");
    expect(r._hint).toContain("figma");
    expect(r._hint).toBe("lint_styles works in: figma.");
    expect(spy).not.toHaveBeenCalled();
    expect(findAll).not.toHaveBeenCalled();
    expect(m.checkpoints).toHaveLength(0);
    spy.mockRestore();
  });

  it("a plan_id apply of a Figma-only write is gated too, before plan() runs", async () => {
    m.figma.editorType = "slides";
    const write = getOperation("populate_text")!;
    const planSpy = write.plan ? vi.spyOn(write, "plan") : null;
    const execSpy = vi.spyOn(write, "execute");
    const out = await dispatchRunOperation(
      msg("populate_text", { node_ids: ["1:9"], _apply: { fingerprint: "x" } }),
      env
    );
    expect((out.result as any).error).toBe("unsupported_editor");
    if (planSpy) expect(planSpy).not.toHaveBeenCalled();
    expect(execSpy).not.toHaveBeenCalled();
    expect(m.checkpoints).toHaveLength(0);
    planSpy?.mockRestore();
    execSpy.mockRestore();
  });

  it("board_to_table in Figma design is refused with the editors it works in", async () => {
    m.figma.editorType = "figma";
    const out = await dispatchRunOperation(msg("board_to_table"), env);
    expect((out.result as any).error).toBe("unsupported_editor");
    expect((out.result as any)._hint).toBe("board_to_table works in: figjam.");
  });

  it("an op that lists every editor runs in Buzz", async () => {
    m.figma.editorType = "buzz";
    const out = await dispatchRunOperation(msg("journal"), env);
    expect(out.success).toBe(true);
    expect((out.result as any).error).toBeUndefined();
  });
});

describe("status and manifest", () => {
  it('status features include "editors"', () => {
    m.figma.editorType = "figjam";
    m.figma.fileKey = "k";
    const reporter = createStatusReporter(m.figma, {
      post: () => {},
      restConfigured: async () => false,
    });
    const s = reporter.buildStatus(false);
    expect(EDITORS_FEATURE).toBe("editors");
    expect(s.features).toContain("editors");
    expect(s.editorType).toBe("figjam");
  });

  it("manifest.json editorType lists figma, figjam, slides and buzz", () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, "..", "..", "manifest.json"), "utf8"));
    expect(manifest.editorType).toEqual(["figma", "figjam", "slides", "buzz"]);
  });
});

describe("start-up in FigJam", () => {
  function figjamMock() {
    const posted: any[] = [];
    const handlers: Record<string, () => void> = {};
    const data = new Map<string, string>();
    const page = { id: "0:1", type: "PAGE", name: "Board", selection: [], children: [] };
    const figma: any = {
      editorType: "figjam",
      showUI: vi.fn(),
      ui: { postMessage: (x: unknown) => posted.push(x), onmessage: null },
      on: (ev: string, cb: () => void) => {
        handlers[ev] = cb;
      },
      root: {
        id: "0:0",
        type: "DOCUMENT",
        name: "Board file",
        children: [page],
        getPluginData: (k: string) => data.get(k) ?? "",
        setPluginData: (k: string, v: string) => void data.set(k, v),
      },
      currentPage: page,
      mixed: Symbol("mixed"),
      clientStorage: { getAsync: async () => undefined, setAsync: async () => {} },
      command: "",
      // No saveVersionHistoryAsync, no editorPreferences, no fileKey.
    };
    (globalThis as any).figma = figma;
    (globalThis as any).__html__ = "";
    return { posted, handlers, figma };
  }

  beforeEach(() => {
    vi.resetModules();
  });

  it("opens, reports status and answers a checkpoint without throwing", async () => {
    const { posted, figma } = figjamMock();
    await import("../code");
    await figma.ui.onmessage({ type: "ws-connected" });
    // The status send is not awaited by the handler.
    await new Promise((r) => setTimeout(r, 0));
    const status = posted.find((p) => p.type === "ws-send" && p.payload?.type === "status");
    expect(status).toBeDefined();
    expect(status.payload.editorType).toBe("figjam");
    expect(status.payload.fileId).toMatch(/^syn_/);
    expect(status.payload.features).toContain("editors");

    await figma.ui.onmessage({
      type: "ws-message",
      payload: {
        type: "run_operation",
        id: "cp",
        operation: "checkpoint",
        params: {},
        session: SESSION,
      },
    });
    const result = posted.find((p) => p.type === "ws-send" && p.payload?.id === "cp");
    expect(result.payload.success).toBe(true);
    expect(result.payload.result.error).toBe("unsupported");
  });

  it("the panel list (__ui_list_operations) shows only FigJam ops", async () => {
    const { posted, figma } = figjamMock();
    await import("../code");
    await figma.ui.onmessage({ type: "__ui_list_operations" });
    const out = posted.find((p) => p.type === "__ui_list_operations_result");
    const names = out.operations.map((o: any) => o.name);
    expect(names).toContain("board_to_table");
    expect(names).toContain("overview");
    expect(names).not.toContain("lint_styles");
    expect(names).not.toContain("audit_deck");
  });
});

describe("review fixes", () => {
  it("list results name the editor", async () => {
    m.figma.editorType = "figjam";
    for (const params of [{}, { category: "all" }, { category: "lint" }, { category: "nope" }]) {
      const r = await handleRunOperationMessage(
        { id: "l", operation: "__list_operations", params },
        env
      );
      expect((r.result as any).editor).toBe("figjam");
    }
  });

  it("move_node stays Figma-only; delete_node and set_text run everywhere", () => {
    for (const editor of ["figjam", "slides", "buzz"] as const) {
      const names = listOperations(undefined, editor).map((o) => o.name);
      expect(names).not.toContain("move_node");
      expect(names).toContain("delete_node");
      expect(names).toContain("set_text");
    }
    expect(listOperations(undefined, "figma").map((o) => o.name)).toContain("move_node");
  });

  it("overview suggests Figma-design next steps only in Figma design", async () => {
    m.figma.editorType = "figjam";
    const jam = await dispatchRunOperation(msg("overview"), env);
    expect((jam.result as any)._next_hints).toBeUndefined();
    m.figma.editorType = "figma";
    const design = await dispatchRunOperation(msg("overview"), env);
    expect((design.result as any)._next_hints).toEqual([
      "validate_ds_compliance",
      "list_variables",
    ]);
  });

  it("delete_node refuses Slides grid rows and the grid", async () => {
    m.figma.editorType = "slides";
    const row = m.addNode("SLIDE_ROW", {});
    const grid = m.addNode("SLIDE_GRID", {});
    const out = await dispatchRunOperation(
      msg("delete_node", { node_ids: [row.id, grid.id] }),
      env
    );
    const r = out.result as any;
    expect(r.deleted).toBe(0);
    expect(r.refused).toEqual([row.id, grid.id]);
    expect(r._hint).toBeDefined();
    expect(row.removed).toBe(false);
    expect(grid.removed).toBe(false);
  });

  it("set_text writes a sticky's text sublayer, loading its font first", async () => {
    m.figma.editorType = "figjam";
    const font = { family: "Inter", style: "Medium" };
    const loaded: unknown[] = [];
    m.figma.loadFontAsync = async (f: unknown) => {
      loaded.push(f);
    };
    const sticky = m.addNode("STICKY", { text: { characters: "old", fontName: font } });
    const out = await dispatchRunOperation(
      msg("set_text", { node_ids: [sticky.id], text: "new" }),
      env
    );
    const r = out.result as any;
    expect(r.updated).toBe(1);
    expect(r.failed).toBe(0);
    expect(sticky.text.characters).toBe("new");
    expect(loaded).toEqual([font]);
    expect(r.journal_entry).toBeDefined();
  });

  it("set_text on a sticky notes the change as untracked, never journal.before", async () => {
    m.figma.editorType = "figjam";
    const sticky = m.addNode("STICKY", {
      text: { characters: "old", fontName: { family: "Inter", style: "Medium" } },
    });
    const journal = {
      before: vi.fn(),
      created: vi.fn(),
      removed: vi.fn(),
      untracked: vi.fn(),
    };
    const ctx = await createOperationContextAsync({ node_ids: [sticky.id], text: "new" }, "page", {
      opName: "set_text",
      journal,
    });
    const r: any = await getOperation("set_text")!.execute(ctx);
    expect(r.updated).toBe(1);
    expect(journal.untracked).toHaveBeenCalledWith(sticky, `text of STICKY ${sticky.id}`);
    expect(journal.before).not.toHaveBeenCalled();
  });

  it("revert after a sticky set_text names the checkpoint instead of restoring", async () => {
    m.figma.editorType = "figjam";
    const sticky = m.addNode("STICKY", {
      text: { characters: "old", fontName: { family: "Inter", style: "Medium" } },
    });
    const write = await dispatchRunOperation(
      msg("set_text", { node_ids: [sticky.id], text: "new" }),
      env
    );
    expect((write.result as any).journal_entry).toBeDefined();
    const out = await dispatchRunOperation(msg("revert"), env);
    const r = out.result as any;
    expect(r.restored).toBe(0);
    const note = r.manual.find((x: any) => x.what.includes(`text of STICKY ${sticky.id}`));
    expect(note).toBeDefined();
    expect(note.checkpoint).toEqual(expect.stringContaining("PluginOS"));
    expect(sticky.text.characters).toBe("new");
  });

  it("set_text loads every font of a mixed-font sublayer", async () => {
    m.figma.editorType = "figjam";
    const a = { family: "Inter", style: "Regular" };
    const b = { family: "Inter", style: "Bold" };
    const loaded: unknown[] = [];
    m.figma.loadFontAsync = async (f: unknown) => {
      if (f === m.figma.mixed) throw new Error("cannot load figma.mixed");
      loaded.push(f);
    };
    const sticky = m.addNode("STICKY", {
      text: {
        characters: "old",
        fontName: m.figma.mixed,
        getStyledTextSegments: () => [{ fontName: a }, { fontName: b }],
      },
    });
    const bare = m.addNode("STICKY", { text: { characters: "keep", fontName: m.figma.mixed } });
    const out = await dispatchRunOperation(
      msg("set_text", { node_ids: [sticky.id, bare.id], text: "new" }),
      env
    );
    const r = out.result as any;
    expect(loaded).toEqual([a, b]);
    expect(sticky.text.characters).toBe("new");
    // Mixed fonts with no way to read them: skipped as failed, unchanged.
    expect(r.updated).toBe(1);
    expect(r.failed).toBe(1);
    expect(bare.text.characters).toBe("keep");
  });
});
