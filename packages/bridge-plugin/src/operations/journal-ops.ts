// `journal` lists write-journal entries; `revert` undoes them without
// clobbering edits made since (global constraints, revert rule):
//   - a node's values are restored only if every journaled prop still
//     deep-equals the recorded after-value; else "changed by someone since";
//   - a node that is gone is skipped ("no longer exists"), never a throw;
//   - a created node is removed only if its journaled values still equal the
//     after-values (its before-values are defaults and never restored) and
//     its subtree holds only nodes the entry created ("holds nodes it did not
//     create" otherwise);
//   - removed nodes, unjournaled changes and truncated entries are never
//     recreated: `manual` names the checkpoint instead.
// revert is a write that is neither journaled nor planned (Rulings 1, 2, 23).
// Nodes on other pages are reached with getNodeByIdAsync and their page's
// loadAsync(); never figma.loadAllPagesAsync.
import { COMPANION_PROPS, JOURNALED_PROPS, type JournaledProp } from "@pluginos/shared";
import { registerOperation } from "./registry";
import { ALL_EDITORS, writableVariableWidth } from "./support";
import type { OperationContext } from "./context";
import {
  cloneValue,
  MIXED_VALUE,
  safeRead,
  subtreeIds,
  type JournalEntry,
} from "../journal/journal";
import { createJournalStore, type JournalStore } from "../journal/store";

const REVERT_TOUCHES: readonly JournaledProp[] = [...JOURNALED_PROPS, "remove"];

const CHANGED = "changed by someone since" as const;
const GONE = "no longer exists" as const;
const HOLDS = "holds nodes it did not create" as const;

type SkipReason = typeof CHANGED | typeof GONE | typeof HOLDS;
type Values = Partial<Record<JournaledProp, unknown>>;

interface RevertTotals {
  restored: number;
  skipped: Array<{ id: string; reason: SkipReason }>;
  removed_created: number;
  manual: Array<{ what: string; checkpoint: string | null }>;
}

/** Structural equality over JSON-clone values. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    if (a.length !== bb.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], bb[i])) return false;
    return true;
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ak = Object.keys(ao);
  if (ak.length !== Object.keys(bo).length) return false;
  for (const k of ak) {
    if (!Object.prototype.hasOwnProperty.call(bo, k)) return false;
    if (!deepEqual(ao[k], bo[k])) return false;
  }
  return true;
}

function isGone(node: any): boolean {
  if (!node) return true;
  try {
    return node.removed === true;
  } catch {
    return true;
  }
}

/** Parent chain walk; [] when a read throws. */
function ancestors(node: any): any[] {
  const out: any[] = [];
  try {
    let p = node.parent;
    while (p) {
      out.push(p);
      p = p.parent;
    }
  } catch {
    // a removed node's parent may not be readable
  }
  return out;
}

class NodeLoader {
  private loadedPages = new Set<string>();
  constructor(private figma: any) {}

  /** The live node, its page loaded; null when it no longer exists. */
  async get(id: string): Promise<any | null> {
    let node: any;
    try {
      node = await this.figma.getNodeByIdAsync(id);
    } catch {
      return null;
    }
    if (isGone(node)) return null;
    const page = ancestors(node).find((p) => safeRead(p, "type") === "PAGE");
    if (page && !this.loadedPages.has(page.id) && typeof page.loadAsync === "function") {
      this.loadedPages.add(page.id);
      try {
        await page.loadAsync();
      } catch {
        // reading the node still works or fails per prop below
      }
    }
    return node;
  }
}

function unchangedSince(node: any, after: Values, before: Values, mixed: unknown): boolean {
  const keys = new Set<string>([...Object.keys(after), ...Object.keys(before)]);
  for (const p of keys) {
    const current = cloneValue(safeRead(node, p), mixed);
    if (!deepEqual(current, (after as any)[p])) return false;
  }
  return true;
}

// Layout mode first (sizing modes and padding need it), size before sizing
// modes (resize() turns AUTO sizing into FIXED), the rest after. Grid counts
// follow layoutMode (they only exist on a GRID frame; restoreNode skips them
// when the before-state was not GRID); the effect style link goes after the
// effects it would otherwise overwrite.
const RESTORE_ORDER = [
  "layoutMode",
  // WRAP is only valid once layoutMode is HORIZONTAL again.
  "layoutWrap",
  "gridRowCount",
  "gridColumnCount",
  "size",
  "primaryAxisSizingMode",
  "counterAxisSizingMode",
  "effects",
  "effectStyleId",
];

async function loadFonts(figma: any, node: any): Promise<void> {
  const fontName = node.fontName;
  if (fontName === figma.mixed) {
    const segs = node.getStyledTextSegments(["fontName"]);
    for (const s of segs) await figma.loadFontAsync(s.fontName);
  } else if (fontName) {
    await figma.loadFontAsync(fontName);
  }
}

function isAliasOrAbsent(v: any): boolean {
  if (v === undefined || v === null) return true;
  return (
    typeof v === "object" &&
    !Array.isArray(v) &&
    v.type === "VARIABLE_ALIAS" &&
    typeof v.id === "string"
  );
}

async function restoreBoundVariables(figma: any, node: any, before: any): Promise<void> {
  const target = (before && typeof before === "object" ? before : {}) as Record<string, any>;
  const current = (safeRead(node, "boundVariables") ?? {}) as Record<string, any>;
  const fields = new Set<string>([...Object.keys(target), ...Object.keys(current)]);
  for (const field of fields) {
    const want = target[field];
    // Only scalar alias fields are restored here. List bindings (fills,
    // strokes, effects...) come back with the paints; other object fields
    // (e.g. componentProperties maps) are left alone.
    if (!isAliasOrAbsent(want) || !isAliasOrAbsent(current[field])) continue;
    if (want) {
      const variable = await figma.variables.getVariableByIdAsync(want.id);
      if (!variable) throw new Error(`variable ${want.id} no longer exists`);
      node.setBoundVariable(field, variable);
    } else if (current[field]) {
      node.setBoundVariable(field, null);
    }
  }
}

async function restoreProp(figma: any, node: any, prop: string, before: Values): Promise<void> {
  const value = (before as any)[prop];
  if (prop === "size") {
    const w = before.width !== undefined ? before.width : node.width;
    const h = before.height !== undefined ? before.height : node.height;
    // Sections have only resizeWithoutConstraints.
    if (typeof node.resize === "function") node.resize(w, h);
    else node.resizeWithoutConstraints(w, h);
    return;
  }
  if (prop === "characters") await loadFonts(figma, node);
  if (prop === "boundVariables") return restoreBoundVariables(figma, node, value);
  if (prop === "componentProperties") {
    const props: Record<string, unknown> = {};
    for (const k of Object.keys((value as object) ?? {})) props[k] = (value as any)[k].value;
    node.setProperties(props);
    return;
  }
  if (prop === "effectStyleId") {
    // Style ids cannot be assigned under dynamic-page access.
    await node.setEffectStyleIdAsync(value ?? "");
    return;
  }
  if (prop === "variableWidthStrokeProperties") {
    // The captured read carries preset points Figma will not take back.
    const writable = writableVariableWidth(value);
    if (writable) node[prop] = writable;
    return;
  }
  node[prop] = value;
}

/** Restore a node's before-values; returns whether anything was restored. */
async function restoreNode(
  figma: any,
  node: any,
  id: string,
  before: Values,
  entry: JournalEntry,
  totals: RevertTotals
): Promise<boolean> {
  // Counts exist only on a GRID frame (writing them elsewhere throws): with a
  // non-GRID before-state there is nothing to restore.
  const wasGrid =
    before.layoutMode !== undefined
      ? before.layoutMode === "GRID"
      : (before as any).gridRowCount !== 0 && (before as any).gridColumnCount !== 0;
  const props = Object.keys(before).filter(
    (p) =>
      p !== "width" &&
      p !== "height" &&
      !(!wasGrid && (p === "gridRowCount" || p === "gridColumnCount")) &&
      // A uniform parent value restores its per-corner/side companions too.
      !Object.keys(COMPANION_PROPS).some(
        (parent) =>
          (COMPANION_PROPS[parent] as readonly string[]).indexOf(p) !== -1 &&
          (before as any)[parent] !== undefined &&
          (before as any)[parent] !== MIXED_VALUE
      )
  );
  if (before.width !== undefined || before.height !== undefined) props.push("size");
  props.sort((a, b) => rank(a) - rank(b));
  let restored = false;
  for (const p of props) {
    const shown = p === "size" ? "width/height" : p;
    // A mixed radius / stroke weight comes back through its per-corner/side props.
    if (
      (before as any)[p] === MIXED_VALUE &&
      (COMPANION_PROPS[p] ?? []).some((c) => (before as any)[c] !== undefined)
    ) {
      continue;
    }
    if (p !== "size" && (before as any)[p] === MIXED_VALUE) {
      totals.manual.push({
        what: `${id} ${shown}: had mixed values before ${entry.op}, not restored`,
        checkpoint: entry.checkpoint,
      });
      continue;
    }
    try {
      await restoreProp(figma, node, p, before);
      restored = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      totals.manual.push({
        what: `${id} ${shown}: could not be restored (${msg})`,
        checkpoint: entry.checkpoint,
      });
    }
  }
  return restored;
}

function rank(p: string): number {
  const i = RESTORE_ORDER.indexOf(p);
  return i === -1 ? RESTORE_ORDER.length : i;
}

/** True when one of `guards` is a descendant of `node`. */
function holdsAny(node: any, guards: any[]): boolean {
  for (const g of guards) if (ancestors(g).indexOf(node) !== -1) return true;
  return false;
}

/** Reverts one entry; false when it could not be reverted at all (truncated). */
async function revertEntry(
  figma: any,
  entry: JournalEntry,
  totals: RevertTotals,
  loader: NodeLoader
): Promise<boolean> {
  const checkpoint = entry.checkpoint;
  const manual = (what: string) => totals.manual.push({ what, checkpoint });

  if (entry.truncated) {
    const count =
      entry.nodes.length + entry.created.length + entry.removed.length + (entry.omittedNodes ?? 0);
    manual(
      `${entry.op} (${entry.id}) was too large to journal values for its ${count} nodes: nothing was restored`
    );
    return false;
  }

  const mixed = figma.mixed;
  const created = new Set(entry.created);
  const removed = new Set(entry.removed.map((r) => r.id));
  // What a created node may hold (Ruling 24): other created nodes and the
  // descendants it had when it was created. Anything else is someone's work.
  const createdSubtree = new Set(entry.createdSubtree ?? []);
  const allowed = new Set<string>([...entry.created, ...createdSubtree]);

  // The revert rule for one node that existed before the entry.
  const restoreExisting = async (n: JournalEntry["nodes"][number]): Promise<void> => {
    const node = await loader.get(n.id);
    if (!node) {
      // Removed in the same call: reported in manual below.
      if (!removed.has(n.id)) totals.skipped.push({ id: n.id, reason: GONE });
      return;
    }
    if (!unchangedSince(node, n.after, n.before, mixed)) {
      totals.skipped.push({ id: n.id, reason: CHANGED });
      return;
    }
    if (await restoreNode(figma, node, n.id, n.before, entry, totals)) totals.restored++;
  };

  // Existing nodes: restore before-values when nothing changed since.
  // Descendants of created nodes are handled after the created nodes: they go
  // with a removed ancestor, or get this same rule when it was kept.
  for (const n of entry.nodes) {
    if (created.has(n.id) || createdSubtree.has(n.id)) continue;
    await restoreExisting(n);
  }

  // Created nodes: deepest first, so children go before their parents. A
  // created node stays (reported "changed by someone since") when its values
  // changed, when its live subtree holds a node it did not hold at creation
  // (human work, a node moved in) or a kept created node, or when the entry
  // could not record its subtree (createdSubtreeTruncated).
  const after = new Map<string, Values>();
  for (const n of entry.nodes) if (created.has(n.id)) after.set(n.id, n.after);
  const live: Array<{ id: string; node: any; depth: number }> = [];
  for (const id of entry.created) {
    const node = await loader.get(id);
    // Missing created nodes (e.g. descendants removed with their parent) are skipped quietly.
    if (node) live.push({ id, node, depth: ancestors(node).length });
  }
  live.sort((a, b) => b.depth - a.depth);
  const keep: any[] = [];
  // Ids that left the document with a created node this revert removed.
  const goneWithCreated = new Set<string>();
  for (const c of live) {
    if (isGone(c.node)) continue;
    const values = after.get(c.id);
    const ids = subtreeIds(c.node);
    // A value change is reported as such; otherwise a subtree holding nodes
    // the entry did not create says so; a subtree that could not be recorded
    // or holds a kept created node stays "changed by someone since".
    let reason: SkipReason | null = null;
    if (values && !unchangedSince(c.node, values, {}, mixed)) reason = CHANGED;
    else if (entry.createdSubtreeTruncated === true) reason = CHANGED;
    else if (ids.some((d) => !allowed.has(d))) reason = HOLDS;
    else if (holdsAny(c.node, keep)) reason = CHANGED;
    if (reason) {
      keep.push(c.node);
      totals.skipped.push({ id: c.id, reason });
      continue;
    }
    try {
      c.node.remove();
      for (const d of ids) goneWithCreated.add(d);
      totals.removed_created++;
    } catch (err) {
      keep.push(c.node);
      const msg = err instanceof Error ? err.message : String(err);
      manual(`created ${c.id} could not be removed (${msg})`);
    }
  }

  // Journaled descendants of created nodes (e.g. a clone's copied children
  // the op changed): gone with a removed created ancestor is reverted; in a
  // kept one they get the normal rule, never silence.
  for (const n of entry.nodes) {
    if (created.has(n.id) || !createdSubtree.has(n.id)) continue;
    if (goneWithCreated.has(n.id)) continue;
    await restoreExisting(n);
  }

  for (const r of entry.removed) {
    const label = r.name ? `${r.type} "${r.name}"` : r.type || "node";
    manual(`${label} (${r.id}) was removed by ${entry.op} and is not recreated`);
  }
  for (const what of entry.notJournaled) {
    manual(`${what} by ${entry.op} was not journaled and is not reverted`);
  }
  if (entry.partial) {
    manual(
      `${entry.op} (${entry.id}) failed partway (partial entry): only its journaled changes were reverted`
    );
  }
  return true;
}

function readLast(v: unknown): number {
  if (v === undefined) return 1;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 1) {
    throw new Error(`last must be a number of at least 1 (got ${JSON.stringify(v)}).`);
  }
  return Math.floor(v);
}

function positiveInt(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
}

registerOperation({
  manifest: {
    name: "revert",
    editors: ALL_EDITORS,
    kind: "write" as const,
    touches: REVERT_TOUCHES,
    journaled: false as const,
    nodeScope: false as const,
    description:
      "Undo journaled writes: one entry by id, or this session's last N. Only values nobody changed since are restored; removed nodes are not recreated (restore the named checkpoint instead).",
    category: "collab" as const,
    params: {
      entry: {
        type: "string",
        required: false,
        description: "Journal entry id to revert (any session's; see journal)",
      },
      last: {
        type: "number",
        required: false,
        description:
          "Revert this session's last N unreverted entries, newest first (default: 1). Reverts nothing (entry_not_revertable) if one of them is too large to revert",
      },
    },
    returns:
      '{ restored, skipped: [{ id, reason }], removed_created, manual: [{ what, checkpoint }], reverted: string[], _note?, error?: "entry_not_revertable", _hint? }',
  },
  async execute(ctx: OperationContext) {
    const figma: any = ctx.figma;
    const store: JournalStore = createJournalStore(figma);
    const totals: RevertTotals = { restored: 0, skipped: [], removed_created: 0, manual: [] };
    const out = (reverted: string[], note?: string) =>
      note ? { ...totals, reverted, _note: note } : { ...totals, reverted };

    let entries: JournalEntry[];
    if (typeof ctx.params.entry === "string") {
      const id = ctx.params.entry;
      const entry = store.get(id);
      if (!entry) {
        throw new Error(`Journal entry '${id}' not found. List entries with the journal op.`);
      }
      if (entry.reverted) return out([], `Entry ${id} was already reverted; nothing changed.`);
      entries = [entry];
    } else {
      const n = readLast(ctx.params.last);
      // The window is this session's newest N unreverted entries. If any of
      // them is truncated, revert nothing: skipping it would undo an older
      // write the user did not ask about (spec 6.5: nothing undone by surprise).
      entries = [];
      for (const e of store.list(ctx.session.id)) {
        if (entries.length >= n) break;
        if (!e.reverted) entries.push(e);
      }
      const blocked = entries.filter((e) => e.truncated);
      if (blocked.length > 0) {
        const how = blocked
          .map(
            (e) =>
              `Entry ${e.id} (${e.op}) was too large to journal values; ` +
              (e.checkpoint
                ? `restore checkpoint ${e.checkpoint} to undo it.`
                : "no checkpoint was taken.")
          )
          .join(" ");
        return {
          error: "entry_not_revertable",
          ...totals,
          reverted: [],
          _hint:
            `${how} Nothing was reverted. To undo an older write anyway, ` +
            "pass entry: <id> (see the journal op).",
        };
      }
      if (entries.length === 0) {
        return out([], "This session has no revertable journal entries; nothing changed.");
      }
    }

    const loader = new NodeLoader(figma);
    const reverted: string[] = [];
    const notes: string[] = [];
    for (const entry of entries) {
      let done: boolean;
      try {
        done = await revertEntry(figma, entry, totals, loader);
      } catch (err) {
        // One bad entry never loses the totals of the others.
        const msg = err instanceof Error ? err.message : String(err);
        totals.manual.push({
          what: `${entry.op} (${entry.id}) could not be reverted (${msg})`,
          checkpoint: entry.checkpoint ?? null,
        });
        continue;
      }
      if (!done) {
        notes.push(
          `Entry ${entry.id} could not be reverted (too large to journal values); ` +
            (entry.checkpoint
              ? `restore checkpoint ${entry.checkpoint} instead.`
              : "no checkpoint was taken.")
        );
        continue;
      }
      reverted.push(entry.id);
      try {
        if (!store.markReverted(entry.id))
          notes.push(`Entry ${entry.id} could not be marked reverted.`);
      } catch {
        notes.push(`Entry ${entry.id} could not be marked reverted.`);
      }
    }
    figma.commitUndo?.();
    return out(reverted, notes.length ? notes.join(" ") : undefined);
  },
});

registerOperation({
  manifest: {
    name: "journal",
    editors: ALL_EDITORS,
    kind: "read" as const,
    nodeScope: false as const,
    description:
      "List write-journal entries in this file, newest first: this session's, or every session's with all_sessions.",
    category: "collab" as const,
    params: {
      all_sessions: {
        type: "boolean",
        required: false,
        description: "Include other sessions' entries (default: false)",
      },
      limit: { type: "number", required: false, description: "Max entries (default: 10)" },
    },
    returns:
      "{ entries: [{ id, sessionLabel, op, at, nodes, created, removed, checkpoint, partial, truncated, reverted }] }",
  },
  async execute(ctx: OperationContext) {
    const store = createJournalStore(ctx.figma as any);
    const list = ctx.params.all_sessions === true ? store.list() : store.list(ctx.session.id);
    const limit = positiveInt(ctx.params.limit, 10);
    return {
      entries: list.slice(0, limit).map((e) => ({
        id: e.id,
        sessionLabel: e.sessionLabel,
        op: e.op,
        at: e.at,
        nodes: e.nodes.length,
        created: e.created.length,
        removed: e.removed.length,
        checkpoint: e.checkpoint,
        partial: e.partial,
        truncated: e.truncated,
        reverted: e.reverted === true,
      })),
    };
  },
});
