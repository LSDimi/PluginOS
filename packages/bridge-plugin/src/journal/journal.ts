// Per-session write journal: records the before/after values of the journaled
// properties a write changes, the nodes it created and removed, and (once the
// entry is saved) stamps `pluginos/lastEditedBy` on every node it touched. Later tasks list and
// revert entries from the store (store.ts).
//
// Only SceneNodes are journaled (Ruling 9): documents, pages, styles and
// variables passed to the writer are ignored.
//
// removed(node): built-in ops call it right BEFORE node.remove(), so name and
// type are still readable. The execute_figma sandbox calls it after a
// successful remove (Ruling 14), when real Figma may only allow reading `id`;
// name/type are read defensively and fall back to "" / "UNKNOWN".
import {
  COMPANION_PROPS,
  JOURNALED_PROPS,
  LAST_EDITED_BY_KEY,
  isReadOnlyOperation,
  type JournaledProp,
  type OperationManifest,
  type SessionContext,
} from "@pluginos/shared";
import type { Recorder } from "../sandbox/figma-proxy";
import { createJournalStore, type JournalStore } from "./store";

type ValueProp = (typeof JOURNALED_PROPS)[number];

export interface JournalEntry {
  id: string; // "<sessionId>/<n>"
  sessionId: string;
  sessionLabel: string;
  op: string;
  at: string;
  checkpoint: string | null;
  nodes: Array<{
    id: string;
    before: Partial<Record<JournaledProp, unknown>>;
    after: Partial<Record<JournaledProp, unknown>>;
  }>;
  created: string[];
  removed: Array<{ id: string; name: string; type: string }>;
  notJournaled: string[];
  partial: boolean;
  truncated: boolean;
  /** Set on truncated entries: how many node ids did not fit under the byte cap. */
  omittedNodes?: number;
  /**
   * Descendant ids of created nodes, taken when each was created (Ruling 24):
   * revert removes a created node only if its live subtree holds nothing else.
   */
  createdSubtree?: string[];
  /** createdSubtree did not fit the byte cap: revert keeps every created node. */
  createdSubtreeTruncated?: boolean;
  /** Set by `revert` once the entry was reverted; a second revert is a no-op. */
  reverted?: boolean;
}

export interface JournalWriter extends Recorder {
  /**
   * A created node. With `node` (or an explicit `subtree`) its descendants at
   * this moment are recorded, so revert can tell them from content added later.
   */
  created(id: string, node?: BaseNode, subtree?: string[]): void;
  /** Forget a node entirely (created and removed in one call, Ruling 18). */
  drop(id: string): void;
  /** Note a property that was written but is not journaled (execute_figma). */
  notJournaled(prop: string): void;
  /** Read after-values and return the entry (not saved, nothing stamped). */
  commit(opts?: { partial?: boolean }): JournalEntry;
  /**
   * Stamp `pluginos/lastEditedBy` = {label, at} on every touched node that
   * still exists. Call after the entry was saved (runWithJournal does).
   */
  stamp(at: string): void;
}

export const MIXED_VALUE = "__mixed__";

const VALUE_PROPS = new Set<string>(JOURNALED_PROPS);

export interface JournalDeps {
  figma?: { mixed: unknown };
  store?: JournalStore;
}

function currentFigma(): any {
  return (globalThis as any).figma;
}

/** JSON clone; figma.mixed (anywhere in the value) becomes "__mixed__". */
export function cloneValue(value: unknown, mixed: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === mixed) return MIXED_VALUE;
  const json = JSON.stringify(value, (_k, v) => (v === mixed ? MIXED_VALUE : v));
  return json === undefined ? undefined : JSON.parse(json);
}

/** Read a prop; undefined when the read throws (e.g. a removed node on real Figma). */
export function safeRead(node: any, prop: string): unknown {
  try {
    return node[prop];
  } catch {
    return undefined;
  }
}

function isRemoved(node: any): boolean {
  try {
    return node.removed === true;
  } catch {
    return true;
  }
}

/** SceneNodes only: has a parent slot and is not a document or page. */
/** Ids of every descendant of `node` (depth first); [] when it has none or reads throw. */
export function subtreeIds(node: any): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    const kids = safeRead(n, "children");
    if (!Array.isArray(kids)) return;
    for (const k of kids) {
      if (!k || typeof k.id !== "string") continue;
      out.push(k.id);
      walk(k);
    }
  };
  walk(node);
  return out;
}

export function isSceneNode(node: any): boolean {
  if (!node || typeof node !== "object" || typeof node.id !== "string") return false;
  if (!("parent" in node)) return false;
  const type = safeRead(node, "type");
  return type !== "DOCUMENT" && type !== "PAGE";
}

export function beginEntry(
  session: SessionContext,
  op: string,
  checkpoint: string | null,
  deps: JournalDeps = {}
): JournalWriter {
  const order: string[] = [];
  const refs = new Map<string, any>();
  const before = new Map<string, Partial<Record<JournaledProp, unknown>>>();
  const props = new Map<string, Set<ValueProp>>();
  const created: string[] = [];
  // Live refs of created nodes, so stamp() reaches them (no sync lookup by id).
  const createdRefs = new Map<string, any>();
  const subtree = new Set<string>();
  const removed: JournalEntry["removed"] = [];
  const notJournaled: string[] = [];
  const mixed = () => (deps.figma ?? currentFigma())?.mixed;

  function track(node: any): void {
    if (!refs.has(node.id)) {
      order.push(node.id);
      before.set(node.id, {});
      props.set(node.id, new Set());
    }
    refs.set(node.id, node);
  }

  function recordBefore(node: BaseNode, prop: JournaledProp): void {
    if (!VALUE_PROPS.has(prop) || !isSceneNode(node)) return;
    track(node);
    const seen = props.get(node.id)!;
    if (seen.has(prop as ValueProp)) return;
    seen.add(prop as ValueProp);
    const v = cloneValue(safeRead(node, prop), mixed());
    if (v !== undefined) before.get(node.id)![prop] = v;
    // A mixed corner radius / stroke weight is only restorable per corner/side.
    for (const c of COMPANION_PROPS[prop] ?? []) recordBefore(node, c);
  }

  return {
    before: recordBefore,

    created(id, node, ids) {
      if (created.indexOf(id) === -1) created.push(id);
      if (node) createdRefs.set(id, node);
      const desc = ids ?? (node ? subtreeIds(node) : []);
      for (const d of desc) subtree.add(d);
    },

    drop(id) {
      const i = order.indexOf(id);
      if (i !== -1) order.splice(i, 1);
      refs.delete(id);
      createdRefs.delete(id);
      const c = created.indexOf(id);
      if (c !== -1) created.splice(c, 1);
      const r = removed.findIndex((x) => x.id === id);
      if (r !== -1) removed.splice(r, 1);
    },

    removed(node) {
      if (!node || typeof (node as any).id !== "string") return;
      // Styles, variables etc. have no parent slot: not journaled (Ruling 9).
      if (!("parent" in node)) return;
      const type = safeRead(node, "type");
      if (type === "DOCUMENT") return;
      if (type === "PAGE") {
        // Pages are not SceneNodes; say so instead of dropping it silently.
        if (notJournaled.indexOf("page removal") === -1) notJournaled.push("page removal");
        return;
      }
      if (removed.some((r) => r.id === node.id)) return;
      const name = safeRead(node, "name");
      removed.push({
        id: node.id,
        name: typeof name === "string" ? name : "",
        type: typeof type === "string" ? type : "UNKNOWN",
      });
    },

    untracked(node, what) {
      const id = node && typeof (node as any).id === "string" ? (node as any).id : "";
      const note = id ? `${what} on ${id}` : what;
      if (notJournaled.indexOf(note) === -1) notJournaled.push(note);
    },

    notJournaled(prop) {
      if (notJournaled.indexOf(prop) === -1) notJournaled.push(prop);
    },

    commit(opts) {
      const store = deps.store ?? createJournalStore(currentFigma());
      const at = new Date().toISOString();
      const m = mixed();
      const nodes: JournalEntry["nodes"] = [];
      for (const id of order) {
        const node = refs.get(id);
        const after: Partial<Record<JournaledProp, unknown>> = {};
        if (!isRemoved(node)) {
          for (const p of props.get(id)!) {
            const v = cloneValue(safeRead(node, p), m);
            if (v !== undefined) after[p] = v;
          }
        }
        nodes.push({ id, before: before.get(id)!, after });
      }
      const entry: JournalEntry = {
        id: store.nextId(session.id),
        sessionId: session.id,
        sessionLabel: session.label,
        op,
        at,
        checkpoint,
        nodes,
        created: created.slice(),
        removed: removed.slice(),
        notJournaled: notJournaled.slice(),
        partial: opts?.partial === true,
        truncated: false,
      };
      const desc = Array.from(subtree).filter((d) => created.indexOf(d) === -1);
      if (desc.length > 0) entry.createdSubtree = desc;
      return entry;
    },

    stamp(at) {
      const value = JSON.stringify({ label: session.label, at });
      // Every node it touched: changed nodes and created nodes that still exist.
      const ids = order.concat(created.filter((id) => order.indexOf(id) === -1));
      for (const id of ids) {
        const node = refs.get(id) ?? createdRefs.get(id);
        if (!node || isRemoved(node)) continue;
        try {
          node.setPluginData(LAST_EDITED_BY_KEY, value);
        } catch {
          // a failed stamp never fails the write
        }
      }
    },
  };
}

/** True when a run_operation call is journaled: a write op, not journaled:false, not a dry run. */
export function shouldJournal(
  manifest: OperationManifest,
  params: Record<string, unknown>
): boolean {
  return (
    manifest.kind === "write" &&
    manifest.journaled !== false &&
    !isReadOnlyOperation(manifest.name, params)
  );
}

function isEmpty(e: JournalEntry): boolean {
  return (
    e.nodes.length === 0 &&
    e.created.length === 0 &&
    e.removed.length === 0 &&
    e.notJournaled.length === 0
  );
}

function stampQuietly(writer: JournalWriter, at: string): void {
  try {
    writer.stamp(at);
  } catch {
    // stamping never fails the write
  }
}

export interface JournaledRun<T> {
  result: T;
  /** The saved entry; undefined when nothing was journaled or the op changed nothing. */
  entry?: JournalEntry;
  /** Set when saving the entry failed (the write itself succeeded). */
  journalError?: string;
}

/**
 * Run a write with its journal writer. On success the entry is committed and
 * saved (unless empty). On a throw, the changes made so far are committed as a
 * partial entry and the error is rethrown naming it.
 */
export async function runWithJournal<T>(
  writer: JournalWriter | undefined,
  store: JournalStore,
  fn: () => Promise<T>
): Promise<JournaledRun<T>> {
  let result: T;
  try {
    result = await fn();
  } catch (err) {
    if (!writer) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    let saved: JournalEntry | undefined;
    try {
      const entry = writer.commit({ partial: true });
      if (!isEmpty(entry)) saved = store.save(entry);
      if (saved) stampQuietly(writer, saved.at);
    } catch {
      // the op's own error is what the caller needs
    }
    if (!saved) throw err;
    const note = `${msg} (journal_entry ${saved.id}, partial)`;
    // Keep the original error (and its stack); only the message names the entry.
    if (err instanceof Error) {
      try {
        err.message = note;
      } catch {
        // a frozen error keeps its own message
      }
      throw err;
    }
    throw note;
  }
  if (!writer) return { result };
  try {
    const entry = writer.commit();
    if (isEmpty(entry)) return { result };
    const saved = store.save(entry);
    stampQuietly(writer, saved.at);
    return { result, entry: saved };
  } catch (err) {
    return { result, journalError: err instanceof Error ? err.message : String(err) };
  }
}
