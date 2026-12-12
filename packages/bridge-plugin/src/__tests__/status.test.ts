import { describe, it, expect, vi } from "vitest";
import { createStatusReporter } from "../status";
import { SYNTHETIC_ID_PLUGINDATA } from "../utils/file-identity";

function mockFigma(opts: { fileKey?: string; readOnly?: boolean } = {}) {
  const store: Record<string, string> = {};
  return {
    fileKey: opts.fileKey,
    editorType: "figma",
    currentPage: { name: "Page 1" },
    root: {
      name: "Design file",
      getPluginData: (k: string) => store[k] ?? "",
      setPluginData: (k: string, v: string) => {
        if (opts.readOnly) throw new Error("read-only file");
        store[k] = v;
      },
    },
    _store: store,
  } as any;
}

function setup(figma: any, now = { t: 1000 }) {
  const post = vi.fn();
  const reporter = createStatusReporter(figma, {
    post,
    restConfigured: async () => false,
    now: () => now.t,
  });
  return { post, reporter, now };
}

const sent = (post: ReturnType<typeof vi.fn>) => post.mock.calls.map((c) => c[0]);

describe("buildStatus", () => {
  it("carries editorType, visibility and lastUserActivityAt", () => {
    const { reporter } = setup(mockFigma());
    expect(reporter.buildStatus(true)).toMatchObject({
      type: "status",
      fileName: "Design file",
      currentPage: "Page 1",
      editorType: "figma",
      visibility: "visible",
      lastUserActivityAt: 1000,
      rest_configured: true,
    });
  });

  it('advertises features ["safe-writes", "progress", "editors"] (Ruling 31)', () => {
    const { reporter } = setup(mockFigma());
    expect(reporter.buildStatus(false).features).toEqual(["safe-writes", "progress", "editors"]);
  });

  it("keeps one id across calls on a read-only file", () => {
    const { reporter } = setup(mockFigma({ readOnly: true }));
    const a = reporter.buildStatus(false).fileId;
    const b = reporter.buildStatus(false).fileId;
    expect(a).toMatch(/^syn_/);
    expect(b).toBe(a);
  });
});

describe("presence updates", () => {
  it("re-sends status when visibility changes, not when it repeats", async () => {
    const { post, reporter } = setup(mockFigma());
    await reporter.setVisibility("hidden");
    await reporter.setVisibility("hidden");
    expect(sent(post)).toHaveLength(1);
    expect(sent(post)[0]).toMatchObject({ type: "ws-send", payload: { visibility: "hidden" } });
  });

  it("selection updates lastUserActivityAt and throttles sends to one per 2 s", async () => {
    const { post, reporter, now } = setup(mockFigma());
    now.t = 5000;
    await reporter.onSelectionChange();
    now.t = 6000;
    await reporter.onSelectionChange();
    expect(sent(post)).toHaveLength(1);
    expect(reporter.buildStatus(false).lastUserActivityAt).toBe(6000);
    now.t = 7001;
    await reporter.onSelectionChange();
    expect(sent(post)).toHaveLength(2);
    expect(sent(post)[1].payload.lastUserActivityAt).toBe(7001);
  });
});

describe("handleRestamp", () => {
  it("sends restamped before a fresh status carrying the new id", async () => {
    const figma = mockFigma();
    figma.root.setPluginData(SYNTHETIC_ID_PLUGINDATA, "syn_dup00000");
    const { post, reporter } = setup(figma);
    await reporter.handleRestamp();
    const msgs = sent(post).map((m) => m.payload);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toMatchObject({ type: "restamped", oldId: "syn_dup00000" });
    expect(msgs[0].newId).toMatch(/^syn_/);
    expect(msgs[0].newId).not.toBe("syn_dup00000");
    expect(msgs[1]).toMatchObject({ type: "status", fileId: msgs[0].newId });
  });

  it("works on a read-only file and keeps the new id afterwards", async () => {
    const { post, reporter } = setup(mockFigma({ readOnly: true }));
    const before = reporter.buildStatus(false).fileId;
    await reporter.handleRestamp();
    const msgs = sent(post).map((m) => m.payload);
    expect(msgs[0]).toMatchObject({ type: "restamped", oldId: before });
    expect(msgs[1].fileId).toBe(msgs[0].newId);
    expect(reporter.buildStatus(false).fileId).toBe(msgs[0].newId);
  });

  it("answers once with an unchanged id and sends no status when the id cannot change", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { post, reporter } = setup(mockFigma({ fileKey: "realkey" }));
    await reporter.handleRestamp();
    expect(sent(post).map((m) => m.payload)).toEqual([
      { type: "restamped", oldId: "realkey", newId: "realkey" },
    ]);
    warn.mockRestore();
  });
});
