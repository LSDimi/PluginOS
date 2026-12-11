import { describe, it, expect, beforeEach } from "vitest";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import {
  createJournalStore,
  utf8Length,
  JOURNAL_MAX_BYTES,
  JOURNAL_MAX_ENTRIES,
  JOURNAL_MAX_SESSIONS,
} from "../store";
import type { JournalEntry } from "../journal";

let m: MockFigma;
beforeEach(() => {
  m = installMockFigma();
});

function entry(sessionId: string, n: number, extra: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: `${sessionId}/${n}`,
    sessionId,
    sessionLabel: "Claude",
    op: "set_fills",
    at: new Date(Date.UTC(2026, 11, 10, 0, 0, n)).toISOString(),
    checkpoint: null,
    nodes: [{ id: `1:${n}`, before: { name: "a" }, after: { name: "b" } }],
    created: [],
    removed: [],
    notJournaled: [],
    partial: false,
    truncated: false,
    ...extra,
  };
}

describe("journal store", () => {
  it("constants match the global constraints", () => {
    expect(JOURNAL_MAX_ENTRIES).toBe(20);
    expect(JOURNAL_MAX_BYTES).toBe(65536);
    expect(JOURNAL_MAX_SESSIONS).toBe(10);
  });

  it("saves one root key per entry plus an index", () => {
    const store = createJournalStore(m.figma);
    store.save(entry("s1", 1));
    expect(m.rootData.has("pluginos/journal/s1/1")).toBe(true);
    expect(m.rootData.has("pluginos/journal/s1/index")).toBe(true);
    expect(store.get("s1/1")!.nodes[0].after).toEqual({ name: "b" });
    expect(store.nextId("s1")).toBe("s1/2");
  });

  it("saving 21 entries keeps 20, deleting the oldest key", () => {
    const store = createJournalStore(m.figma);
    for (let n = 1; n <= 21; n++) store.save(entry("s1", n));
    const list = store.list("s1");
    expect(list).toHaveLength(20);
    expect(list[0].id).toBe("s1/21");
    expect(list[19].id).toBe("s1/2");
    expect(m.rootData.has("pluginos/journal/s1/1")).toBe(false);
    expect(store.get("s1/1")).toBeNull();
  });

  it("a 70 000-byte entry is saved truncated: node ids kept, no values", () => {
    const store = createJournalStore(m.figma);
    const big = "x".repeat(70000);
    const e = entry("s1", 1, {
      checkpoint: "v1",
      nodes: [
        { id: "1:1", before: { characters: big }, after: { characters: "" } },
        { id: "1:2", before: { name: "a" }, after: { name: "b" } },
      ],
    });
    expect(JSON.stringify(e).length).toBeGreaterThan(70000);
    const saved = store.save(e);
    expect(saved.truncated).toBe(true);
    const got = store.get("s1/1")!;
    expect(got.truncated).toBe(true);
    expect(got.checkpoint).toBe("v1");
    expect(got.nodes.map((n) => n.id)).toEqual(["1:1", "1:2"]);
    for (const n of got.nodes) {
      expect(n.before).toEqual({});
      expect(n.after).toEqual({});
    }
    expect(m.rootData.get("pluginos/journal/s1/1")!.length).toBeLessThanOrEqual(65536);
  });

  it("a ~3 000-node entry is cut to the ids that fit, never over the cap", () => {
    const store = createJournalStore(m.figma);
    const nodes = Array.from({ length: 3000 }, (_, i) => ({
      id: `123:${i}`,
      before: { name: "before-ü" },
      after: { name: "after" },
    }));
    const removed = Array.from({ length: 500 }, (_, i) => ({
      id: `9:${i}`,
      name: "gone",
      type: "RECTANGLE",
    }));
    const saved = store.save(entry("s1", 1, { checkpoint: "v7", nodes, removed }));
    const raw = m.rootData.get("pluginos/journal/s1/1")!;
    expect(utf8Length(raw)).toBeLessThanOrEqual(65536);
    const got = store.get("s1/1")!;
    expect(got.truncated).toBe(true);
    expect(got.checkpoint).toBe("v7");
    expect(got.omittedNodes).toBeGreaterThan(0);
    expect(got.nodes.length + got.created.length + got.removed.length + got.omittedNodes!).toBe(
      3500
    );
    expect(got.nodes[0]).toEqual({ id: "123:0", before: {}, after: {} });
    expect(saved).toEqual(got);
  });

  it("keeps at most 10 sessions: an 11th session drops the least recently saved one", () => {
    const store = createJournalStore(m.figma);
    for (let i = 1; i <= 10; i++) {
      store.save(entry(`s${i}`, 1, { at: new Date(Date.UTC(2026, 11, 10, 0, i)).toISOString() }));
    }
    // s1 saves again, so s2 is now the least recently saved.
    store.save(entry("s1", 2, { at: new Date(Date.UTC(2026, 11, 10, 1)).toISOString() }));
    store.save(entry("s11", 1, { at: new Date(Date.UTC(2026, 11, 10, 2)).toISOString() }));
    expect(m.rootData.has("pluginos/journal/s2/index")).toBe(false);
    expect(m.rootData.has("pluginos/journal/s2/1")).toBe(false);
    expect(store.list("s2")).toEqual([]);
    expect(store.list("s1").map((e) => e.id)).toEqual(["s1/2", "s1/1"]);
    expect(store.get("s11/1")).not.toBeNull();
    const sessions = new Set(store.list().map((e) => e.sessionId));
    expect(sessions.size).toBe(10);
  });

  it("list() with no session returns every session's entries, newest first", () => {
    const store = createJournalStore(m.figma);
    store.save(entry("s1", 1));
    store.save(entry("s2", 2));
    store.save(entry("s1", 3));
    expect(store.list().map((e) => e.id)).toEqual(["s1/3", "s2/2", "s1/1"]);
    expect(store.list("s2").map((e) => e.id)).toEqual(["s2/2"]);
  });

  it("get() on an unknown id returns null", () => {
    const store = createJournalStore(m.figma);
    expect(store.get("nope/1")).toBeNull();
    expect(store.get("garbage")).toBeNull();
  });
});

describe("journal store: markReverted", () => {
  it("marks the entry reverted without touching the index or other entries", () => {
    const store = createJournalStore(m.figma);
    store.save(entry("s1", 1));
    store.save(entry("s1", 2));
    const indexBefore = m.rootData.get("pluginos/journal/s1/index");
    const twoBefore = m.rootData.get("pluginos/journal/s1/2");
    expect(store.markReverted("s1/1")).toBe(true);
    expect(store.get("s1/1")!.reverted).toBe(true);
    expect(store.get("s1/1")!.nodes[0].after).toEqual({ name: "b" });
    expect(m.rootData.get("pluginos/journal/s1/index")).toBe(indexBefore);
    expect(m.rootData.get("pluginos/journal/s1/2")).toBe(twoBefore);
    expect(store.list("s1").map((e) => e.id)).toEqual(["s1/2", "s1/1"]);
    expect(store.nextId("s1")).toBe("s1/3");
  });

  it("returns false for an unknown or evicted entry and writes nothing", () => {
    const store = createJournalStore(m.figma);
    for (let n = 1; n <= 21; n++) store.save(entry("s1", n));
    const keys = Array.from(m.rootData.keys()).sort();
    expect(store.markReverted("s1/1")).toBe(false);
    expect(store.markReverted("nope/1")).toBe(false);
    expect(Array.from(m.rootData.keys()).sort()).toEqual(keys);
  });

  it("keeps the byte cap: an entry right at the cap is truncated rather than overflowing", () => {
    const store = createJournalStore(m.figma);
    const base = entry("s1", 1, {
      nodes: [{ id: "1:1", before: { name: "" }, after: { name: "" } }],
    });
    const pad = JOURNAL_MAX_BYTES - utf8Length(JSON.stringify(base));
    const full = entry("s1", 1, {
      nodes: [{ id: "1:1", before: { name: "x".repeat(pad) }, after: { name: "" } }],
    });
    expect(utf8Length(JSON.stringify(full))).toBe(JOURNAL_MAX_BYTES);
    expect(store.save(full).truncated).toBe(false);
    expect(store.markReverted("s1/1")).toBe(true);
    const raw = m.rootData.get("pluginos/journal/s1/1")!;
    expect(utf8Length(raw)).toBeLessThanOrEqual(JOURNAL_MAX_BYTES);
    const got = store.get("s1/1")!;
    expect(got.reverted).toBe(true);
    expect(got.truncated).toBe(true);
  });
});

describe("journal store: created subtree over the cap (Ruling 24)", () => {
  it("drops createdSubtree first and marks createdSubtreeTruncated, keeping the values", () => {
    const store = createJournalStore(m.figma);
    const ids = Array.from({ length: 8000 }, (_, i) => `12:${i}`);
    const stored = store.save(entry("s1", 1, { created: ["9:1"], createdSubtree: ids }));
    expect(stored.truncated).toBe(false);
    expect(stored.createdSubtreeTruncated).toBe(true);
    expect(stored.createdSubtree).toEqual([]);
    expect(stored.nodes[0].after).toEqual({ name: "b" });
    expect(utf8Length(m.rootData.get("pluginos/journal/s1/1")!)).toBeLessThanOrEqual(
      JOURNAL_MAX_BYTES
    );
  });
});
