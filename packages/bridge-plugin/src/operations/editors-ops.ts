// Plan 4 operations for the other editors: audit_deck (Slides),
// board_to_table (FigJam), buzz_bulk_fill (Buzz). The dispatcher refuses each
// one outside its editor (manifest `editors`); each still feature-detects its
// API and returns `unsupported` instead of throwing.
import type { OperationPlan } from "@pluginos/shared";
import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { hasApi, parseJsonParam, unsupported } from "./support";
import { pageOf } from "./plan-util";

const TITLE_MIN_SIZE = 32;

function invalidParam(param: string, reason: string, hint: string) {
  return { error: "invalid_param" as const, param, reason, _hint: hint };
}

/** Every TEXT node under `node` (depth-first). */
function textNodes(node: any): any[] {
  const out: any[] = [];
  const walk = (n: any) => {
    for (const c of n.children ?? []) {
      if (c.type === "TEXT") out.push(c);
      walk(c);
    }
  };
  walk(node);
  return out;
}

/** The font sizes used in a text node (mixed sizes read per segment). */
function fontSizes(figma: any, node: any): number[] {
  const size = node.fontSize;
  if (typeof size === "number") return [size];
  if (size === figma.mixed && typeof node.getStyledTextSegments === "function") {
    return node
      .getStyledTextSegments(["fontSize"])
      .map((s: any) => s.fontSize)
      .filter((v: unknown) => typeof v === "number");
  }
  return [];
}

/** Load every font a text node (or text sublayer) uses. */
async function loadFonts(figma: any, node: any): Promise<void> {
  const fontName = node.fontName;
  if (fontName === figma.mixed && typeof node.getStyledTextSegments === "function") {
    for (const s of node.getStyledTextSegments(["fontName"])) await figma.loadFontAsync(s.fontName);
  } else if (fontName) {
    await figma.loadFontAsync(fontName);
  }
}

// --- audit_deck (Slides) ---
registerOperation({
  manifest: {
    name: "audit_deck",
    editors: ["slides"],
    kind: "read" as const,
    nodeScope: false as const,
    description:
      "Audit a Slides deck: empty slides, slides without a title (no text of 32 px or more) and text below a minimum size. Speaker notes are not checked.",
    category: "content" as const,
    params: {
      min_font_size: {
        type: "number",
        required: false,
        default: 24,
        description: "Text smaller than this (px) is flagged as small_text (default 24).",
      },
    },
    returns:
      '{ slides, issues: [{ slideId, slide: "row.col" (1-based), rule: "empty_slide" | "no_title" | "small_text", detail }], total_issues, cancelled? }',
  },
  async execute(ctx: OperationContext) {
    const figma: any = ctx.figma;
    if (!hasApi(figma, "getCanvasGrid")) {
      return unsupported("figma.getCanvasGrid is not available (Figma Slides only)");
    }
    const min =
      typeof ctx.params.min_font_size === "number" && ctx.params.min_font_size > 0
        ? ctx.params.min_font_size
        : 24;
    const grid: any[][] = figma.getCanvasGrid();
    let total = 0;
    for (const row of grid) total += (row ?? []).filter(Boolean).length;
    const issues: Array<{ slideId: string; slide: string; rule: string; detail: string }> = [];
    let slides = 0;
    let cancelled = false;
    for (let r = 0; r < grid.length && !cancelled; r++) {
      const row = grid[r] ?? [];
      for (let c = 0; c < row.length; c++) {
        const slide = row[c];
        if (!slide) continue;
        if (ctx.isCancelled()) {
          cancelled = true;
          break;
        }
        slides++;
        ctx.progress(slides, total, "Auditing slides");
        const at = { slideId: slide.id, slide: `${r + 1}.${c + 1}` };
        if ((slide.children ?? []).length === 0) {
          issues.push({ ...at, rule: "empty_slide", detail: "The slide has no layers." });
          continue;
        }
        let titled = false;
        for (const t of textNodes(slide)) {
          const sizes = fontSizes(figma, t);
          if (sizes.length === 0) continue;
          if (Math.max(...sizes) >= TITLE_MIN_SIZE) titled = true;
          const smallest = Math.min(...sizes);
          if (smallest < min) {
            issues.push({
              ...at,
              rule: "small_text",
              detail: `${t.id} "${t.name}": ${smallest} px < ${min} px`,
            });
          }
        }
        if (!titled) {
          issues.push({
            ...at,
            rule: "no_title",
            detail: `No text of ${TITLE_MIN_SIZE} px or more.`,
          });
        }
      }
    }
    return {
      slides,
      issues: issues.slice(0, ctx.MAX_RESULTS),
      total_issues: issues.length,
      ...(cancelled ? { cancelled: true } : {}),
    };
  },
});

// --- board_to_table (FigJam) ---
const BOARD_COLUMNS = ["text", "author", "color"];

function toHex(c: number): string {
  const v = Math.round(Math.max(0, Math.min(1, c)) * 255).toString(16);
  return v.length === 1 ? "0" + v : v;
}

function stickyColor(node: any): string {
  const fills = Array.isArray(node.fills) ? node.fills : [];
  const solid = fills.find((f: any) => f && f.type === "SOLID" && f.visible !== false);
  if (!solid) return "";
  return ("#" + toHex(solid.color.r) + toHex(solid.color.g) + toHex(solid.color.b)).toUpperCase();
}

function stickyCell(node: any, column: string): string {
  if (column === "text") return node.text?.characters ?? "";
  if (column === "author") return node.authorName ?? "";
  return stickyColor(node);
}

function box(node: any): { x: number; y: number; width: number; height: number } {
  const b = node.absoluteBoundingBox;
  if (b) return b;
  return { x: node.x ?? 0, y: node.y ?? 0, width: node.width ?? 0, height: node.height ?? 0 };
}

/**
 * Reading order on a board: stickies whose top edges lie within half the
 * median sticky height of a row's first sticky share that row (hand-placed
 * stickies are rarely aligned to the pixel); rows go top to bottom, each row
 * left to right.
 */
function boardOrder(stickies: any[]): any[] {
  const heights = stickies.map((s) => box(s).height).sort((a, b) => a - b);
  const tolerance = (heights[Math.floor(heights.length / 2)] ?? 0) / 2;
  const byY = stickies.slice().sort((a, b) => box(a).y - box(b).y);
  const rows: any[][] = [];
  let rowTop = -Infinity;
  for (const s of byY) {
    const y = box(s).y;
    if (rows.length === 0 || y - rowTop > tolerance) {
      rows.push([]);
      rowTop = y;
    }
    rows[rows.length - 1].push(s);
  }
  const out: any[] = [];
  for (const row of rows) out.push(...row.sort((a, b) => box(a).x - box(b).x));
  return out;
}

/** Stickies among `nodes` and their descendants, once each. */
function collectStickies(nodes: readonly any[]): any[] {
  const seen = new Set<string>();
  const out: any[] = [];
  const visit = (n: any) => {
    if (!n || seen.has(n.id)) return;
    seen.add(n.id);
    if (n.type === "STICKY") out.push(n);
    for (const c of n.children ?? []) visit(c);
  };
  for (const n of nodes) visit(n);
  return out;
}

registerOperation({
  manifest: {
    name: "board_to_table",
    editors: ["figjam"],
    kind: "write" as const,
    touches: ["create", "width", "height"] as const,
    description:
      "Turn FigJam stickies into a table: a header row plus one row per sticky (top-to-bottom, left-to-right), placed to the right of the stickies. The stickies are not changed.",
    category: "data" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: false,
        description: "Stickies (or containers holding them). Default: every sticky in scope.",
      },
      scope: {
        type: "string",
        required: false,
        description: "'page' (default) or 'selection'; ignored when node_ids is given.",
      },
      columns: {
        type: "string[]",
        required: false,
        default: BOARD_COLUMNS,
        description: 'Columns, any of "text", "author", "color" (default all three).',
      },
    },
    returns: "{ tableId, rows } | { error: 'no_stickies' | 'invalid_param' | 'unsupported' }",
  },
  async execute(ctx: OperationContext) {
    const figma: any = ctx.figma;
    if (!hasApi(figma, "createTable")) {
      return unsupported("figma.createTable is not available (FigJam only)");
    }
    const columns = Array.isArray(ctx.params.columns)
      ? (ctx.params.columns as string[])
      : BOARD_COLUMNS;
    const bad = columns.filter((c) => BOARD_COLUMNS.indexOf(c) === -1);
    if (columns.length === 0 || bad.length > 0) {
      return invalidParam(
        "columns",
        bad.length > 0 ? `unknown column(s): ${bad.join(", ")}` : "no columns",
        `Use any of: ${BOARD_COLUMNS.join(", ")}.`
      );
    }
    const stickies = collectStickies(ctx.nodes);
    if (stickies.length === 0) {
      return {
        error: "no_stickies",
        _hint: "No stickies in scope. Pass node_ids of stickies or select some.",
      };
    }
    const ordered = boardOrder(stickies);
    // Stickies that share a section get the table in it, placed in the
    // section's coordinates; otherwise it goes on their page.
    const shared: any = ordered[0].parent;
    // Only a section: a frame may clip the table or lay it out by auto-layout.
    const inContainer =
      !!shared &&
      shared.type === "SECTION" &&
      typeof shared.appendChild === "function" &&
      ordered.every((s: any) => s.parent === shared);
    let right = -Infinity;
    let top = Infinity;
    for (const s of ordered) {
      const b = inContainer
        ? { x: s.x ?? 0, y: s.y ?? 0, width: s.width ?? 0, height: s.height ?? 0 }
        : box(s);
      right = Math.max(right, b.x + b.width);
      top = Math.min(top, b.y);
    }

    const table = figma.createTable(ordered.length + 1, columns.length);
    ctx.journal?.created(table.id, table);
    const container = inContainer ? shared : pageOf(ordered[0]);
    if (container && table.parent !== container && typeof container.appendChild === "function") {
      container.appendChild(table);
    }
    table.x = right + 100;
    table.y = top;

    const loaded = new Set<string>();
    const fill = async (r: number, c: number, value: string) => {
      const cell = table.cellAt(r, c);
      const key = JSON.stringify(cell.text.fontName ?? null);
      if (!loaded.has(key)) {
        await loadFonts(figma, cell.text);
        loaded.add(key);
      }
      cell.text.characters = value;
    };
    for (let c = 0; c < columns.length; c++) await fill(0, c, columns[c]);
    for (let r = 0; r < ordered.length; r++) {
      for (let c = 0; c < columns.length; c++) {
        await fill(r + 1, c, stickyCell(ordered[r], columns[c]));
      }
    }
    // A section does not grow by itself: make room for the table in it.
    if (
      inContainer &&
      shared.type === "SECTION" &&
      typeof shared.resizeWithoutConstraints === "function"
    ) {
      const needW = table.x + (table.width ?? 0) + 40;
      const needH = table.y + (table.height ?? 0) + 40;
      if (needW > shared.width || needH > shared.height) {
        ctx.journal?.before(shared, "width");
        ctx.journal?.before(shared, "height");
        shared.resizeWithoutConstraints(
          Math.max(shared.width, needW),
          Math.max(shared.height, needH)
        );
      }
    }
    figma.commitUndo();
    return { tableId: table.id, rows: ordered.length };
  },
});

// --- buzz_bulk_fill (Buzz) ---
type Row = Record<string, unknown>;

function readRows(
  ctx: OperationContext
): { ok: true; rows: Row[] } | { ok: false; error: ReturnType<typeof invalidParam> } {
  const parsed = parseJsonParam<unknown>(ctx.params.rows, "rows");
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const rows = parsed.value;
  const isRow = (r: unknown) => r !== null && typeof r === "object" && !Array.isArray(r);
  if (!Array.isArray(rows) || !rows.every(isRow)) {
    return {
      ok: false,
      error: invalidParam(
        "rows",
        "expected a JSON array of objects",
        'Pass rows like [{"Title": "Hello", "Body": "World"}] (text-layer name to value).'
      ),
    };
  }
  const max =
    typeof ctx.params.max_rows === "number" && ctx.params.max_rows > 0 ? ctx.params.max_rows : 50;
  if (rows.length > max) {
    return {
      ok: false,
      error: invalidParam(
        "rows",
        `${rows.length} rows exceed max_rows ${max}`,
        "Pass fewer rows, or raise max_rows."
      ),
    };
  }
  return { ok: true, rows: rows as Row[] };
}

async function findTemplate(ctx: OperationContext): Promise<any | null> {
  const id = ctx.params.template_id;
  if (typeof id !== "string" || !id) return null;
  const node: any = await ctx.figma.getNodeByIdAsync(id);
  if (!node || node.type === "DOCUMENT" || node.type === "PAGE") return null;
  return node;
}

/** The canvas-grid row holding `node`, or 0. */
function gridRow(figma: any, node: any): number {
  if (!hasApi(figma, "getCanvasGrid")) return 0;
  const grid: any[][] = figma.getCanvasGrid();
  for (let r = 0; r < grid.length; r++) {
    if ((grid[r] ?? []).some((n: any) => n && n.id === node.id)) return r;
  }
  return 0;
}

/** One copy of the template, next to it on the canvas. */
function duplicate(figma: any, template: any, offset: number): any {
  if (template.type === "COMPONENT" && hasApi(figma, "buzz", "createInstance")) {
    return figma.buzz.createInstance(template, gridRow(figma, template));
  }
  const copy = template.clone();
  const parent = template.parent;
  if (parent && typeof parent.insertChild === "function" && Array.isArray(parent.children)) {
    const at = parent.children.indexOf(template);
    if (at !== -1) parent.insertChild(Math.min(at + 1 + offset, parent.children.length), copy);
  }
  return copy;
}

registerOperation({
  manifest: {
    name: "buzz_bulk_fill",
    editors: ["buzz"],
    kind: "write" as const,
    touches: ["create", "characters"] as const,
    description:
      'Make one copy of a Buzz template per row and fill its text layers by name. Copies are named "<template> · <row number>". The template is not changed.',
    category: "content" as const,
    params: {
      template_id: {
        type: "string",
        required: true,
        description: "Id of the template asset (frame or component) to copy.",
      },
      rows: {
        type: "string",
        required: true,
        description:
          'JSON array of objects mapping text-layer names to values, e.g. [{"Title": "Hello"}].',
      },
      max_rows: {
        type: "number",
        required: false,
        default: 50,
        description: "Refuse more rows than this (default 50).",
      },
    },
    returns:
      "{ created: string[], created_count, skipped_fields: string[], cancelled? } | { error: 'invalid_param' | 'not_found' | 'unsupported' }",
  },
  // One new asset per row: more than 25 rows returns a plan first.
  async plan(ctx: OperationContext): Promise<OperationPlan> {
    const none = { nodeIds: [], pageIds: [], summary: "Nothing to create.", sample: [] };
    // No Buzz API: no plan; execute returns `unsupported`.
    if (!hasApi(ctx.figma, "buzz", "getTextContent")) return none;
    const parsed = readRows(ctx);
    const template = parsed.ok ? await findTemplate(ctx) : null;
    if (!parsed.ok || !template) return none;
    const page = pageOf(template) ?? ctx.figma.currentPage;
    return {
      // One entry per copy to create, each the template's id: the copies do
      // not exist yet. Limitation: the plan fingerprint therefore covers only
      // the template's `characters` (undefined for a frame), so an apply is
      // not stale when the template's text layers or the rows' targets change
      // between plan and apply; the rows themselves are re-sent with the apply.
      nodeIds: parsed.rows.map(() => template.id),
      pageIds: [page.id],
      summary: `Create ${parsed.rows.length} copies of "${template.name}" and fill their text.`,
      sample: parsed.rows.slice(0, 5),
    };
  },
  async execute(ctx: OperationContext) {
    const figma: any = ctx.figma;
    if (!hasApi(figma, "buzz", "getTextContent")) {
      return unsupported("figma.buzz is not available (Figma Buzz only)");
    }
    const parsed = readRows(ctx);
    if (!parsed.ok) return parsed.error;
    const template = await findTemplate(ctx);
    if (!template) {
      return {
        error: "not_found",
        _hint: `No template found for: ${String(ctx.params.template_id)}. Pass the id of an asset in this file.`,
      };
    }

    const created: string[] = [];
    const skipped = new Set<string>();
    let cancelled = false;
    for (let i = 0; i < parsed.rows.length; i++) {
      if (ctx.isCancelled()) {
        cancelled = true;
        break;
      }
      const row = parsed.rows[i];
      const copy = duplicate(figma, template, i);
      ctx.journal?.created(copy.id, copy);
      try {
        copy.name = `${template.name} · ${i + 1}`;
      } catch {
        // A copy that cannot be renamed keeps the template's name.
      }
      created.push(copy.id);
      const fields: any[] = figma.buzz.getTextContent(copy);
      for (const key of Object.keys(row)) {
        const matches = fields.filter((f) => f.node && f.node.name === key);
        if (matches.length === 0) {
          skipped.add(key);
          continue;
        }
        const raw = row[key];
        const value = raw === null || raw === undefined ? "" : String(raw);
        for (const f of matches) {
          await loadFonts(figma, f.node);
          ctx.journal?.before(f.node, "characters");
          await f.setValueAsync(value);
        }
      }
      ctx.progress(i + 1, parsed.rows.length, "Filling copies");
    }
    figma.commitUndo();
    return {
      created: created.slice(0, ctx.MAX_RESULTS),
      created_count: created.length,
      skipped_fields: Array.from(skipped),
      ...(cancelled ? { cancelled: true } : {}),
    };
  },
});
