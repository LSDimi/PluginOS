// Journal storage in figma.root plugin data (shared by every session that
// opens the file). One key per entry, `pluginos/journal/<sessionId>/<n>`, and
// one index per session, `pluginos/journal/<sessionId>/index`, holding
// `{ next, ids, at }` (entry numbers oldest first, last save time).
// At most JOURNAL_MAX_SESSIONS sessions are kept (Ruling 16): a new session's
// first save deletes the least recently saved session's entries and index.
import { JOURNAL_KEY_PREFIX } from "@pluginos/shared";
import type { JournalEntry } from "./journal";

export const JOURNAL_MAX_ENTRIES = 20;
export const JOURNAL_MAX_BYTES = 65536;
export const JOURNAL_MAX_SESSIONS = 10;

interface SessionIndex {
  next: number;
  ids: number[];
  /** ISO time of the last save ("" for indexes written before this field). */
  at?: string;
}

/** The part of the plugin API the store needs. */
export interface JournalStoreHost {
  root: {
    getPluginData(key: string): string;
    setPluginData(key: string, value: string): void;
    getPluginDataKeys(): string[];
  };
}

export interface JournalStore {
  /** Saves the entry (truncated if over the byte cap) and returns what was stored. */
  save(entry: JournalEntry): JournalEntry;
  /** Entries newest first; every session's when sessionId is omitted. */
  list(sessionId?: string): JournalEntry[];
  get(id: string): JournalEntry | null;
  /** The id the next entry of this session will get. */
  nextId(sessionId: string): string;
  /**
   * Mark a stored entry `reverted: true`. Rewrites only that entry's key (the
   * index, its order and the session's last-save time stay as they are) and
   * keeps the byte cap. False when the entry is not in the store.
   */
  markReverted(id: string): boolean;
}

/** UTF-8 byte length (TextEncoder is not available in the Figma sandbox). */
export function utf8Length(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

const fits = (e: JournalEntry) => utf8Length(JSON.stringify(e)) <= JOURNAL_MAX_BYTES;

/**
 * Drop the created subtree first (createdSubtreeTruncated). Then keep only
 * node ids and the checkpoint reference. If that is still over the
 * cap, keep the leading ids that fit (nodes, then created, then removed) and
 * count the rest in `omittedNodes`. The result always fits.
 */
function truncate(entry: JournalEntry): JournalEntry {
  // Ruling 24: the created subtree goes first (revert then keeps every
  // created node); the values stay if that is enough.
  if (entry.createdSubtree && entry.createdSubtree.length > 0) {
    entry = { ...entry, createdSubtree: [], createdSubtreeTruncated: true };
    if (fits(entry)) return entry;
  }
  const t: JournalEntry = {
    ...entry,
    nodes: entry.nodes.map((n) => ({ id: n.id, before: {}, after: {} })),
    truncated: true,
  };
  if (fits(t)) return t;
  t.removed = t.removed.map((r) => ({ id: r.id, name: "", type: "" }));
  t.notJournaled = [];
  if (fits(t)) return t;

  const total = t.nodes.length + t.created.length + t.removed.length;
  const out: JournalEntry = {
    ...t,
    nodes: [],
    created: [],
    removed: [],
    // Reserve the widest count so adding the real one later cannot overflow.
    omittedNodes: total,
  };
  let used = utf8Length(JSON.stringify(out));
  let kept = 0;
  const add = <T>(items: T[], into: T[]): boolean => {
    for (const item of items) {
      const cost = utf8Length(JSON.stringify(item)) + 1; // + comma
      if (used + cost > JOURNAL_MAX_BYTES) return false;
      into.push(item);
      used += cost;
      kept++;
    }
    return true;
  };
  if (add(t.nodes, out.nodes) && add(t.created, out.created)) add(t.removed, out.removed);
  out.omittedNodes = total - kept;
  return out;
}

function splitId(id: string): { sessionId: string; n: number } | null {
  const slash = id.lastIndexOf("/");
  if (slash <= 0) return null;
  const n = Number(id.slice(slash + 1));
  if (!Number.isInteger(n) || n < 1) return null;
  return { sessionId: id.slice(0, slash), n };
}

export function createJournalStore(host: JournalStoreHost): JournalStore {
  const root = host.root;
  const entryKey = (sessionId: string, n: number) => `${JOURNAL_KEY_PREFIX}${sessionId}/${n}`;
  const indexKey = (sessionId: string) => `${JOURNAL_KEY_PREFIX}${sessionId}/index`;

  function readIndex(sessionId: string): SessionIndex {
    const raw = root.getPluginData(indexKey(sessionId));
    if (!raw) return { next: 1, ids: [] };
    try {
      const parsed = JSON.parse(raw) as SessionIndex;
      if (typeof parsed.next === "number" && Array.isArray(parsed.ids)) return parsed;
    } catch {
      // fall through: a corrupt index starts over
    }
    return { next: 1, ids: [] };
  }

  function readEntry(sessionId: string, n: number): JournalEntry | null {
    const raw = root.getPluginData(entryKey(sessionId, n));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as JournalEntry;
    } catch {
      return null;
    }
  }

  function deleteSession(sessionId: string): void {
    for (const n of readIndex(sessionId).ids) root.setPluginData(entryKey(sessionId, n), "");
    root.setPluginData(indexKey(sessionId), "");
  }

  /** Before a new session's first save: drop the least recently saved sessions. */
  function makeRoomFor(sessionId: string): void {
    const others = sessionIds().filter((s) => s !== sessionId);
    if (others.length < JOURNAL_MAX_SESSIONS) return;
    const byAge = others
      .map((s) => ({ s, at: readIndex(s).at ?? "" }))
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (let i = 0; i <= others.length - JOURNAL_MAX_SESSIONS; i++) deleteSession(byAge[i].s);
  }

  function sessionIds(): string[] {
    const suffix = "/index";
    return root
      .getPluginDataKeys()
      .filter((k) => k.startsWith(JOURNAL_KEY_PREFIX) && k.endsWith(suffix))
      .map((k) => k.slice(JOURNAL_KEY_PREFIX.length, k.length - suffix.length));
  }

  function listSession(sessionId: string): JournalEntry[] {
    const out: JournalEntry[] = [];
    const ids = readIndex(sessionId).ids;
    for (let i = ids.length - 1; i >= 0; i--) {
      const e = readEntry(sessionId, ids[i]);
      if (e) out.push(e);
    }
    return out;
  }

  return {
    save(entry) {
      const parts = splitId(entry.id);
      if (!parts || parts.sessionId !== entry.sessionId) {
        throw new Error(`Invalid journal entry id '${entry.id}'`);
      }
      let stored = entry;
      let json = JSON.stringify(stored);
      if (utf8Length(json) > JOURNAL_MAX_BYTES) {
        stored = truncate(entry);
        json = JSON.stringify(stored);
      }
      const index = readIndex(parts.sessionId);
      if (index.ids.length === 0) makeRoomFor(parts.sessionId);
      root.setPluginData(entryKey(parts.sessionId, parts.n), json);

      if (index.ids.indexOf(parts.n) === -1) index.ids.push(parts.n);
      index.next = Math.max(index.next, parts.n + 1);
      index.at = stored.at;
      while (index.ids.length > JOURNAL_MAX_ENTRIES) {
        const oldest = index.ids.shift()!;
        root.setPluginData(entryKey(parts.sessionId, oldest), "");
      }
      root.setPluginData(indexKey(parts.sessionId), JSON.stringify(index));
      return stored;
    },

    list(sessionId) {
      if (sessionId !== undefined) return listSession(sessionId);
      const all: JournalEntry[] = [];
      for (const s of sessionIds()) all.push(...listSession(s));
      return all.sort((a, b) => {
        if (a.at !== b.at) return a.at < b.at ? 1 : -1;
        return (splitId(b.id)?.n ?? 0) - (splitId(a.id)?.n ?? 0);
      });
    },

    get(id) {
      const parts = splitId(id);
      if (!parts) return null;
      if (readIndex(parts.sessionId).ids.indexOf(parts.n) === -1) return null;
      return readEntry(parts.sessionId, parts.n);
    },

    nextId(sessionId) {
      return `${sessionId}/${readIndex(sessionId).next}`;
    },

    markReverted(id) {
      const parts = splitId(id);
      if (!parts) return false;
      if (readIndex(parts.sessionId).ids.indexOf(parts.n) === -1) return false;
      const entry = readEntry(parts.sessionId, parts.n);
      if (!entry) return false;
      let marked: JournalEntry = { ...entry, reverted: true };
      if (!fits(marked)) marked = truncate(marked);
      root.setPluginData(entryKey(parts.sessionId, parts.n), JSON.stringify(marked));
      return true;
    },
  };
}
