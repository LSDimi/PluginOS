// Task 6: audit_deck (Slides), board_to_table (FigJam), buzz_bulk_fill (Buzz).
import { describe, it, expect, beforeEach } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import { createOperationContextAsync } from "../context";
import { getOperation } from "../index";

const SESSION = { id: "s-editors-ops", label: "Claude" };
const env = { isHidden: () => false };
let seq = 0;
function msg(operation: string, params: Record<string, unknown> = {}) {
  return { id: `o${++seq}`, type: "run_operation", operation, params, session: SESSION };
}

let m: MockFigma;
beforeEach(() => {
  m = installMockFigma();
});

async function run(
  op: string,
  params: Record<string, unknown>,
  scope: "page" | "selection",
  live: { isCancelled?: () => boolean; progress?: (d: number, t?: number) => void } = {}
) {
  const ctx = await createOperationContextAsync(params, scope, { opName: op, ...live });
  return (await getOperation(op)!.execute(ctx)) as any;
}

function text(parent: MockNode, fontSize: number, characters = "Hello"): MockNode {
  const t = m.addNode("TEXT", { fontSize, characters });
  parent.appendChild(t);
  return t;
}

describe("audit_deck (Slides)", () => {
  beforeEach(() => {
    m.figma.editorType = "slides";
  });

  it("flags an empty slide and a 12 px text", async () => {
    const titled = m.addNode("SLIDE", { name: "Intro" });
    text(titled, 40, "Welcome");
    const empty = m.addNode("SLIDE", { name: "Blank" });
    const small = m.addNode("SLIDE", { name: "Details" });
    text(small, 40, "Details");
    const tiny = text(small, 12, "fine print");
    m.figma.getCanvasGrid = () => [[titled, empty], [small]];

    const r = await run("audit_deck", {}, "page");
    expect(r.slides).toBe(3);
    expect(r.issues).toContainEqual(
      expect.objectContaining({ slideId: empty.id, slide: "1.2", rule: "empty_slide" })
    );
    const smallIssue = r.issues.find((i: any) => i.rule === "small_text");
    expect(smallIssue).toMatchObject({ slideId: small.id, slide: "2.1" });
    expect(smallIssue.detail).toContain(tiny.id);
    expect(smallIssue.detail).toContain("12");
    // The titled slide has no issue.
    expect(r.issues.filter((i: any) => i.slideId === titled.id)).toEqual([]);
  });

  it("flags a slide with text but no title-size text", async () => {
    const s = m.addNode("SLIDE", {});
    text(s, 28);
    m.figma.getCanvasGrid = () => [[s]];
    const r = await run("audit_deck", { min_font_size: 24 }, "page");
    expect(r.issues.map((i: any) => i.rule)).toEqual(["no_title"]);
  });

  it("without getCanvasGrid returns unsupported", async () => {
    const r = await run("audit_deck", {}, "page");
    expect(r.error).toBe("unsupported");
  });

  it("reports progress per slide and stops when cancelled", async () => {
    const slides = [0, 1, 2].map(() => m.addNode("SLIDE", {}));
    m.figma.getCanvasGrid = () => [slides];
    const progress: number[] = [];
    const full = await run("audit_deck", {}, "page", { progress: (d) => void progress.push(d) });
    expect(progress).toEqual([1, 2, 3]);
    expect(full.cancelled).toBeUndefined();

    let checks = 0;
    const r = await run("audit_deck", {}, "page", { isCancelled: () => ++checks > 1 });
    expect(r.cancelled).toBe(true);
    expect(r.slides).toBe(1);
  });
});

function sticky(characters: string, author: string, x: number, y: number): MockNode {
  return m.addNode("STICKY", {
    x,
    y,
    width: 200,
    height: 200,
    authorName: author,
    text: { characters, fontName: { family: "Inter", style: "Medium" } },
    fills: [{ type: "SOLID", color: { r: 1, g: 0.8, b: 0 } }],
  });
}

function installCreateTable() {
  m.figma.createTable = (rows: number, cols: number) => {
    const cells: any[][] = [];
    for (let r = 0; r < rows; r++) {
      cells.push([]);
      for (let c = 0; c < cols; c++) {
        cells[r].push({ text: { characters: "", fontName: { family: "Inter", style: "Medium" } } });
      }
    }
    return m.addNode("TABLE", {
      numRows: rows,
      numColumns: cols,
      width: cols * 192,
      height: rows * 80,
      cellAt: (r: number, c: number) => cells[r][c],
    });
  };
}

describe("board_to_table (FigJam)", () => {
  beforeEach(() => {
    m.figma.editorType = "figjam";
    installCreateTable();
  });

  it("builds a 3-row table for two stickies with a text, author, color header", async () => {
    const a = sticky("Idea A", "Ann", 0, 0);
    const b = sticky("Idea B", "Bo", 300, 0);
    const out = await dispatchRunOperation(msg("board_to_table", { node_ids: [b.id, a.id] }), env);
    const r = out.result as any;
    expect(r.rows).toBe(2);
    const table = m.nodes.get(r.tableId)!;
    expect(table.numRows).toBe(3);
    expect(table.numColumns).toBe(3);
    const row = (i: number) => [0, 1, 2].map((c) => table.cellAt(i, c).text.characters);
    expect(row(0)).toEqual(["text", "author", "color"]);
    // Rows follow the board: top-to-bottom, left-to-right.
    expect(row(1)).toEqual(["Idea A", "Ann", "#FFCC00"]);
    expect(row(2)).toEqual(["Idea B", "Bo", "#FFCC00"]);
    // Placed to the right of the stickies.
    expect(table.x).toBeGreaterThan(500);
    expect(r.journal_entry).toBeDefined();
  });

  it("puts the table in the section that holds the stickies, beside them", async () => {
    const section = m.addNode("SECTION", { x: 1000, y: 1000, width: 900, height: 600 });
    const a = sticky("Idea A", "Ann", 0, 0);
    const b = sticky("Idea B", "Bo", 300, 0);
    section.appendChild(a);
    section.appendChild(b);
    const out = await dispatchRunOperation(msg("board_to_table", { node_ids: [a.id, b.id] }), env);
    const table = m.nodes.get((out.result as any).tableId)!;
    expect(table.parent).toBe(section);
    // Section coordinates: right of the rightmost sticky (300 + 200) plus a gap.
    expect(table.x).toBe(600);
    expect(table.y).toBe(0);
  });

  it("grows the section to hold the table", async () => {
    const section = m.addNode("SECTION", { x: 0, y: 0, width: 560, height: 560 });
    section.resizeWithoutConstraints = (w: number, h: number) => {
      section.width = w;
      section.height = h;
    };
    const a = sticky("Idea A", "Ann", 20, 20);
    section.appendChild(a);
    const out = await dispatchRunOperation(msg("board_to_table", { node_ids: [a.id] }), env);
    const table = m.nodes.get((out.result as any).tableId)!;
    expect(table.parent).toBe(section);
    expect(section.width).toBeGreaterThanOrEqual(table.x + (table.width as number));
  });

  it("returns no_stickies when the scope holds none", async () => {
    const f = m.addNode("FRAME", {});
    const out = await dispatchRunOperation(msg("board_to_table", { node_ids: [f.id] }), env);
    expect((out.result as any).error).toBe("no_stickies");
    expect(Array.from(m.nodes.values()).some((n) => n.type === "TABLE")).toBe(false);
  });

  it("without createTable returns unsupported", async () => {
    delete m.figma.createTable;
    const a = sticky("Idea A", "Ann", 0, 0);
    const out = await dispatchRunOperation(msg("board_to_table", { node_ids: [a.id] }), env);
    expect((out.result as any).error).toBe("unsupported");
  });

  it("stickies 1 px apart in y share a row and go left to right", async () => {
    const a = sticky("Left", "Ann", 0, 1);
    const b = sticky("Right", "Bo", 300, 0);
    const out = await dispatchRunOperation(msg("board_to_table", { node_ids: [b.id, a.id] }), env);
    const table = m.nodes.get((out.result as any).tableId)!;
    expect(table.cellAt(1, 0).text.characters).toBe("Left");
    expect(table.cellAt(2, 0).text.characters).toBe("Right");
  });

  it("rejects an unknown column", async () => {
    const a = sticky("Idea A", "Ann", 0, 0);
    const out = await dispatchRunOperation(
      msg("board_to_table", { node_ids: [a.id], columns: ["text", "votes"] }),
      env
    );
    expect((out.result as any).error).toBe("invalid_param");
  });
});

function buzzTemplate(): MockNode {
  const tpl = m.addNode("FRAME", { name: "Post" });
  const title = m.addNode("TEXT", { name: "Title", characters: "T" });
  const body = m.addNode("TEXT", { name: "Body", characters: "B" });
  tpl.appendChild(title);
  tpl.appendChild(body);
  return tpl;
}

function installBuzz() {
  const setCalls: Array<{ id: string; value: string }> = [];
  m.figma.buzz = {
    getTextContent(node: MockNode) {
      const out: any[] = [];
      const walk = (n: MockNode) => {
        for (const c of n.children ?? []) {
          if (c.type === "TEXT") {
            out.push({
              value: c.characters,
              node: c,
              async setValueAsync(v: string) {
                setCalls.push({ id: c.id, value: v });
                c.characters = v;
              },
            });
          }
          walk(c);
        }
      };
      walk(node);
      return out;
    },
  };
  return setCalls;
}

// The mock's clone() does not copy children; give each copy its own text layers.
function deepClone(tpl: MockNode) {
  tpl.clone = () => {
    const copy = m.addNode("FRAME", { name: tpl.name });
    for (const c of tpl.children ?? []) {
      copy.appendChild(m.addNode("TEXT", { name: c.name, characters: c.characters }));
    }
    return copy;
  };
}

describe("buzz_bulk_fill (Buzz)", () => {
  beforeEach(() => {
    m.figma.editorType = "buzz";
  });

  it("without figma.buzz returns unsupported", async () => {
    const tpl = buzzTemplate();
    const out = await dispatchRunOperation(
      msg("buzz_bulk_fill", { template_id: tpl.id, rows: JSON.stringify([{ Title: "x" }]) }),
      env
    );
    expect((out.result as any).error).toBe("unsupported");
  });

  it("without figma.buzz, 26 rows return unsupported, not a plan", async () => {
    const tpl = buzzTemplate();
    const rows = Array.from({ length: 26 }, (_, i) => ({ Title: `r${i}` }));
    const out = await dispatchRunOperation(
      msg("buzz_bulk_fill", { template_id: tpl.id, rows: JSON.stringify(rows), max_rows: 30 }),
      env
    );
    expect((out.result as any)._plan).toBeUndefined();
    expect((out.result as any).error).toBe("unsupported");
  });

  it("stops early when cancelled and says so", async () => {
    installBuzz();
    const tpl = buzzTemplate();
    deepClone(tpl);
    const rows = [{ Title: "One" }, { Title: "Two" }, { Title: "Three" }];
    let checks = 0;
    const r = await run(
      "buzz_bulk_fill",
      { template_id: tpl.id, rows: JSON.stringify(rows) },
      "page",
      { isCancelled: () => ++checks > 1 }
    );
    expect(r.created).toHaveLength(1);
    expect(r.cancelled).toBe(true);
  });

  it("fills two rows' text in two copies of the template", async () => {
    installBuzz();
    const tpl = buzzTemplate();
    deepClone(tpl);
    const rows = [
      { Title: "One", Body: "First", Missing: "?" },
      { Title: "Two", Body: "Second" },
    ];
    const out = await dispatchRunOperation(
      msg("buzz_bulk_fill", { template_id: tpl.id, rows: JSON.stringify(rows) }),
      env
    );
    const r = out.result as any;
    expect(r.created).toHaveLength(2);
    expect(r.skipped_fields).toEqual(["Missing"]);
    const texts = (id: string) =>
      (m.nodes.get(id)!.children ?? []).map((c: MockNode) => [c.name, c.characters]);
    expect(texts(r.created[0])).toEqual([
      ["Title", "One"],
      ["Body", "First"],
    ]);
    expect(texts(r.created[1])).toEqual([
      ["Title", "Two"],
      ["Body", "Second"],
    ]);
    // Copies are numbered, so they can be told apart.
    expect(r.created.map((id: string) => m.nodes.get(id)!.name)).toEqual([
      `${tpl.name} · 1`,
      `${tpl.name} · 2`,
    ]);
    // The template is untouched.
    expect(tpl.children!.map((c) => c.characters)).toEqual(["T", "B"]);
  });

  it("more rows than max_rows is invalid_param", async () => {
    installBuzz();
    const tpl = buzzTemplate();
    const rows = Array.from({ length: 3 }, (_, i) => ({ Title: `r${i}` }));
    const out = await dispatchRunOperation(
      msg("buzz_bulk_fill", { template_id: tpl.id, rows: JSON.stringify(rows), max_rows: 2 }),
      env
    );
    expect((out.result as any).error).toBe("invalid_param");
    expect((out.result as any).param).toBe("rows");
  });

  it("bad JSON rows is invalid_param", async () => {
    installBuzz();
    const tpl = buzzTemplate();
    const out = await dispatchRunOperation(
      msg("buzz_bulk_fill", { template_id: tpl.id, rows: "[{" }),
      env
    );
    expect((out.result as any).error).toBe("invalid_param");
  });

  it("26 rows (max_rows 30) returns a _plan and creates nothing", async () => {
    installBuzz();
    const tpl = buzzTemplate();
    deepClone(tpl);
    const before = m.nodes.size;
    const rows = Array.from({ length: 26 }, (_, i) => ({ Title: `r${i}` }));
    const out = await dispatchRunOperation(
      msg("buzz_bulk_fill", { template_id: tpl.id, rows: JSON.stringify(rows), max_rows: 30 }),
      env
    );
    expect(out.success).toBe(true);
    const plan = (out.result as any)._plan;
    expect(plan).toBeDefined();
    expect(plan.nodeIds).toHaveLength(26);
    expect(m.nodes.size).toBe(before);
    expect(m.checkpoints).toHaveLength(0);

    // The plan applies: 26 copies.
    const apply = await dispatchRunOperation(
      msg("buzz_bulk_fill", {
        template_id: tpl.id,
        rows: JSON.stringify(rows),
        max_rows: 30,
        _apply: { fingerprint: plan.fingerprint, nodeFingerprints: plan.nodeFingerprints },
      }),
      env
    );
    expect((apply.result as any).created).toHaveLength(26);
  });

  it("an unknown template is not_found", async () => {
    installBuzz();
    const out = await dispatchRunOperation(
      msg("buzz_bulk_fill", { template_id: "9:9", rows: JSON.stringify([{ Title: "x" }]) }),
      env
    );
    expect((out.result as any).error).toBe("not_found");
  });
});
