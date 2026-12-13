import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  installMockFigma,
  type MockFigma,
  type MockNode,
} from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import { createOperationContextAsync } from "../context";
import { getOperation } from "../index";

const SESSION = { id: "s-motion", label: "Claude" };
const env = { isHidden: () => false };
let seq = 0;

let m: MockFigma;

const STYLES = [
  { type: "FIGMA", styleId: "S:opacity", name: "motion.preset_name.opacity", props: {} },
  { type: "FIGMA", styleId: "S:text", name: "motion.preset_name.text_stagger", props: {} },
];

function installMotion(): void {
  m.figma.motion = { figmaAnimationStyles: () => STYLES };
}

function animated(props: Record<string, unknown> = {}): MockNode {
  const n = m.addNode("FRAME", {
    name: "Hero",
    animationStyles: [],
    manualKeyframeTracks: {},
    // Live Figma: every node, animated or not, reports a default 2 s timeline.
    timelines: [{ id: "tl", duration: 2 }],
    applyAnimationStyle: vi.fn(() => "applied"),
    applyManualKeyframeTrack: vi.fn(),
    ...props,
  });
  return n;
}

beforeEach(() => {
  m = installMockFigma();
  (globalThis as any).figma = m.figma;
  m.figma.base64Encode = (b: Uint8Array) => Buffer.from(b).toString("base64");
});

async function run(
  op: string,
  params: Record<string, unknown>,
  opts: {
    imagesSupported?: boolean;
    progress?: any;
    isCancelled?: () => boolean;
    opName?: string;
  } = {}
): Promise<any> {
  const operation = getOperation(op)!;
  const ctx = await createOperationContextAsync(params, "selection", {
    imagesSupported: opts.imagesSupported ?? true,
    progress: opts.progress,
    isCancelled: opts.isCancelled,
    opName: opts.opName,
  });
  return operation.execute(ctx);
}

function dispatch(op: string, params: Record<string, unknown>) {
  return dispatchRunOperation(
    { id: `r${++seq}`, type: "run_operation", operation: op, params, session: SESSION },
    env
  );
}

describe("motion manifests", () => {
  it("registers the six ops in category motion", () => {
    for (const name of [
      "audit_motion",
      "lint_motion",
      "apply_animation_style",
      "create_stagger",
      "set_keyframes",
      "export_motion",
    ]) {
      expect(getOperation(name)!.manifest.category).toBe("motion");
    }
    for (const name of ["apply_animation_style", "create_stagger", "set_keyframes"]) {
      const man = getOperation(name)!.manifest;
      expect(man).toMatchObject({ kind: "write", journaled: false, checkpoint: true, touches: [] });
    }
  });
});

describe("missing Motion API", () => {
  it("every op returns unsupported and changes nothing", async () => {
    const n = animated();
    const calls: Array<[string, Record<string, unknown>]> = [
      ["audit_motion", { node_ids: [n.id] }],
      ["lint_motion", { node_ids: [n.id] }],
      ["apply_animation_style", { node_ids: [n.id], style: "opacity" }],
      ["create_stagger", { node_ids: [n.id], style: "opacity" }],
      [
        "set_keyframes",
        { node_id: n.id, field: "OPACITY", keyframes: '[{"t":0,"value":0},{"t":100,"value":1}]' },
      ],
      ["export_motion", { node_id: n.id }],
    ];
    for (const [op, params] of calls) {
      const r = await run(op, params);
      expect(r.error, op).toBe("unsupported");
      expect(typeof r._hint, op).toBe("string");
    }
    expect(n.applyAnimationStyle).not.toHaveBeenCalled();
    expect(n.applyManualKeyframeTrack).not.toHaveBeenCalled();
  });

  it("a node without applyAnimationStyle is unsupported", async () => {
    installMotion();
    const n = animated({ applyAnimationStyle: undefined });
    const r = await run("apply_animation_style", { node_ids: [n.id], style: "opacity" });
    expect(r.error).toBe("unsupported");
  });
});

describe("audit_motion / lint_motion", () => {
  beforeEach(installMotion);

  it("audit_motion reports an animated top-level frame with unbound easing", async () => {
    const n = animated({
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 0.5, timelineOffset: 0 }],
      manualKeyframeTracks: {
        OPACITY: {
          keyframes: [
            { timelinePosition: 0, easing: { type: "EASE_OUT" } },
            { timelinePosition: 0.8, easing: { type: "EASE_OUT" } },
          ],
        },
      },
    });
    const plain = animated({ name: "Plain" });
    const r = await run("audit_motion", { node_ids: [n.id, plain.id] });
    expect(r.animated_nodes).toHaveLength(1);
    expect(r.animated_nodes[0]).toMatchObject({
      nodeId: n.id,
      nodeName: "Hero",
      styles: 1,
      tracks: 1,
      duration_ms: 800,
      easing: "EASE_OUT",
      easing_bound: false,
      top_level: true,
    });
    expect(r.counts).toEqual({ animated: 1, unbound_easing: 1, no_easing: 0, top_level: 1 });
    expect(typeof r.summary).toBe("string");
  });

  it("audit_motion treats variable-alias easing as bound", async () => {
    const n = animated({
      manualKeyframeTracks: {
        OPACITY: {
          keyframes: [
            { timelinePosition: 0, easing: { type: "VARIABLE_ALIAS", id: "V:1" } },
            { timelinePosition: 0.2, easing: { type: "VARIABLE_ALIAS", id: "V:1" } },
          ],
        },
      },
    });
    const r = await run("audit_motion", { node_ids: [n.id] });
    expect(r.animated_nodes[0].easing_bound).toBe(true);
    expect(r.counts.unbound_easing).toBe(0);
  });

  it("a 0.5 s style reads 500 ms despite the default 2 s timeline", async () => {
    const n = animated({
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 0.5, timelineOffset: 0 }],
    });
    const r = await run("audit_motion", { node_ids: [n.id] });
    expect(r.animated_nodes[0].duration_ms).toBe(500);
    const lint = await run("lint_motion", { node_ids: [n.id] });
    expect(lint.issues.map((i: any) => i.rule)).not.toContain("duration_over_max");
  });

  it("a node with only the default timeline is not animated", async () => {
    const plain = animated({ name: "Plain" });
    const r = await run("audit_motion", { node_ids: [plain.id] });
    expect(r.animated_nodes).toHaveLength(0);
  });

  it("lint_motion flags a 1500 ms animation as duration_over_max", async () => {
    const n = animated({
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 1.5, timelineOffset: 0 }],
    });
    const r = await run("lint_motion", { node_ids: [n.id] });
    expect(r.issues.map((i: any) => i.rule)).toContain("duration_over_max");
    const ok = await run("lint_motion", { node_ids: [n.id], max_duration_ms: 2000 });
    expect(ok.issues.map((i: any) => i.rule)).not.toContain("duration_over_max");
  });

  it("lint_motion flags linear easing, unbound easing and more than 3 tracks", async () => {
    const kf = (type: string) => ({
      keyframes: [
        { timelinePosition: 0, easing: { type } },
        { timelinePosition: 0.1, easing: { type } },
      ],
    });
    const n = animated({
      manualKeyframeTracks: {
        OPACITY: kf("LINEAR"),
        WIDTH: kf("EASE_OUT"),
        HEIGHT: kf("EASE_OUT"),
        ROTATION: kf("EASE_OUT"),
      },
    });
    const r = await run("lint_motion", { node_ids: [n.id] });
    const rules = r.issues.map((i: any) => i.rule);
    expect(rules).toEqual(
      expect.arrayContaining(["linear_easing", "easing_not_bound", "too_many_tracks"])
    );
    expect(r.issues[0]).toMatchObject({ nodeId: n.id, nodeName: "Hero" });
  });
});

describe("apply_animation_style", () => {
  beforeEach(installMotion);

  it("applies a style by short name, converting ms to seconds", async () => {
    const n = animated();
    const r = await run("apply_animation_style", {
      node_ids: [n.id],
      style: "opacity",
      duration_ms: 400,
      delay_ms: 100,
    });
    expect(n.applyAnimationStyle).toHaveBeenCalledWith("S:opacity", {
      duration: 0.4,
      timelineOffset: 0.1,
    });
    expect(r).toEqual({ updated: 1, styleId: "S:opacity" });
  });

  it("an unknown style is invalid_param with available names", async () => {
    const n = animated();
    const r = await run("apply_animation_style", { node_ids: [n.id], style: "nope" });
    expect(r).toMatchObject({ error: "invalid_param", param: "style" });
    expect(r._hint).toContain("opacity");
    expect(r._hint).toContain("text_stagger");
    expect(n.applyAnimationStyle).not.toHaveBeenCalled();
  });

  it("26 node_ids return a plan and apply nothing", async () => {
    const nodes = Array.from({ length: 26 }, () => animated());
    const out = await dispatch("apply_animation_style", {
      node_ids: nodes.map((x) => x.id),
      style: "opacity",
    });
    expect(out.success).toBe(true);
    expect((out as any).result._plan.nodeIds).toHaveLength(26);
    expect(nodes[0].applyAnimationStyle).not.toHaveBeenCalled();
    expect(m.checkpoints).toHaveLength(0);
  });

  it("1 node dispatches, takes a checkpoint and records no journal entry", async () => {
    const n = animated();
    const out = await dispatch("apply_animation_style", { node_ids: [n.id], style: "opacity" });
    expect(out.success).toBe(true);
    expect((out as any).result.updated).toBe(1);
    expect((out as any).result.journal_entry).toBeUndefined();
    expect(m.checkpoints).toHaveLength(1);
    // M1: with no journal entry, the result names the checkpoint to restore from.
    expect((out as any).result.checkpoint).toBe(m.checkpoints[0].title);
  });
});

describe("create_stagger", () => {
  beforeEach(installMotion);

  it("offsets 3 nodes by step_ms", async () => {
    const nodes = [animated(), animated(), animated()];
    const r = await run("create_stagger", {
      node_ids: nodes.map((x) => x.id),
      style: "opacity",
      step_ms: 100,
    });
    expect(r).toEqual({ updated: 3, step_ms: 100, styleId: "S:opacity" });
    const offsets = nodes.map(
      (x) => (x.applyAnimationStyle as any).mock.calls[0][1].timelineOffset
    );
    expect(offsets).toEqual([0, 0.1, 0.2]);
  });

  it("defaults step to 80 ms", async () => {
    const nodes = [animated(), animated()];
    const r = await run("create_stagger", { node_ids: nodes.map((x) => x.id), style: "opacity" });
    expect(r.step_ms).toBe(80);
    expect((nodes[1].applyAnimationStyle as any).mock.calls[0][1].timelineOffset).toBe(0.08);
  });

  it("one TEXT node uses the TextStagger style natively", async () => {
    const t = animated({ type: "TEXT" });
    const r = await run("create_stagger", { node_ids: [t.id], style: "opacity" });
    expect((t.applyAnimationStyle as any).mock.calls[0][0]).toBe("S:text");
    expect(r.updated).toBe(1);
    // M6: say which style was applied instead of the requested one.
    expect(r.styleId).toBe("S:text");
  });

  it("26 node_ids return a plan", async () => {
    const nodes = Array.from({ length: 26 }, () => animated());
    const out = await dispatch("create_stagger", {
      node_ids: nodes.map((x) => x.id),
      style: "opacity",
    });
    expect((out as any).result._plan.nodeIds).toHaveLength(26);
  });
});

describe("set_keyframes", () => {
  beforeEach(installMotion);

  const kfs = '[{"t":0,"value":0},{"t":500,"value":1}]';

  it("applies a FLOAT track in seconds", async () => {
    const n = animated();
    const r = await run("set_keyframes", { node_id: n.id, field: "OPACITY", keyframes: kfs });
    expect(n.applyManualKeyframeTrack).toHaveBeenCalledWith(
      { type: "PROPERTY", name: "OPACITY" },
      {
        keyframes: [
          {
            timelinePosition: 0,
            value: { type: "FLOAT", value: 0 },
            easing: { type: "EASE_IN_AND_OUT" },
          },
          {
            timelinePosition: 0.5,
            value: { type: "FLOAT", value: 1 },
            easing: { type: "EASE_IN_AND_OUT" },
          },
        ],
      }
    );
    expect(r).toEqual({ nodeId: n.id, field: "OPACITY", keyframes: 2 });
  });

  it("rejects bad JSON, fewer than 2, unsorted, unknown field and unknown easing", async () => {
    const n = animated();
    const bad: Array<Record<string, unknown>> = [
      { keyframes: "not json" },
      { keyframes: '[{"t":0}]' },
      { keyframes: '[{"t":0,"value":0}]' },
      { keyframes: '[{"t":500,"value":0},{"t":100,"value":1}]' },
      { keyframes: kfs, field: "NOPE" },
      { keyframes: kfs, easing: "WOBBLY" },
    ];
    for (const extra of bad) {
      const r = await run("set_keyframes", { node_id: n.id, field: "OPACITY", ...extra });
      expect(r.error, JSON.stringify(extra)).toBe("invalid_param");
    }
    expect(n.applyManualKeyframeTrack).not.toHaveBeenCalled();
  });

  it("an unknown node is not_found", async () => {
    const r = await run("set_keyframes", { node_id: "9:9", field: "OPACITY", keyframes: kfs });
    expect(r.error).toBe("not_found");
  });
});

describe("export_motion", () => {
  beforeEach(installMotion);

  function topFrame(bytes = new Uint8Array([1, 2, 3, 4])): MockNode {
    return animated({
      width: 1200,
      height: 600,
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 0.5, timelineOffset: 0 }],
      exportAsync: vi.fn(async () => bytes),
    });
  }

  it("exports a top-level animated frame as mp4 with a _file", async () => {
    const n = topFrame();
    const r = await run("export_motion", { node_id: n.id });
    expect(n.exportAsync).toHaveBeenCalledWith({
      format: "MP4",
      fps: 24,
      quality: "MEDIUM",
      constraint: { type: "WIDTH", value: 800 },
    });
    expect(r).toMatchObject({ node_id: n.id, name: "Hero", format: "mp4", bytes: 4 });
    expect(r._file).toEqual({ data: "AQIDBA==", mimeType: "video/mp4", name: "Hero.mp4" });
  });

  it("supports gif and webm and clamps gif fps", async () => {
    const n = topFrame();
    const g = await run("export_motion", { node_id: n.id, format: "gif", fps: 60 });
    expect(g._file.mimeType).toBe("image/gif");
    expect(g._file.name).toBe("Hero.gif");
    expect((n.exportAsync as any).mock.calls[0][0]).toMatchObject({ format: "GIF", fps: 30 });
    const w = await run("export_motion", { node_id: n.id, format: "webm" });
    expect(w._file).toMatchObject({ mimeType: "video/webm", name: "Hero.webm" });
  });

  it("gif accepts 8 and 15 fps (live GIF rates); mp4 rejects them", async () => {
    const n = topFrame();
    for (const fps of [8, 12, 15, 24, 30]) {
      const g = await run("export_motion", { node_id: n.id, format: "gif", fps });
      expect(g.error, String(fps)).toBeUndefined();
    }
    const calls = (n.exportAsync as any).mock.calls.map((c: any[]) => c[0].fps);
    expect(calls).toEqual([8, 12, 15, 24, 30]);
    const bad = await run("export_motion", { node_id: n.id, format: "mp4", fps: 15 });
    expect(bad.error).toBe("invalid_param");
    const badGif = await run("export_motion", { node_id: n.id, format: "gif", fps: 10 });
    expect(badGif.error).toBe("invalid_param");
  });

  it("keeps the file name free of path characters", async () => {
    const n = topFrame();
    n.name = "a/b\\c";
    const r = await run("export_motion", { node_id: n.id });
    expect(r._file.name).toBe("a_b_c.mp4");
  });

  it("a child frame is not_top_level", async () => {
    const parent = m.addNode("FRAME", { name: "P" });
    const n = topFrame();
    n.parent = parent;
    const r = await run("export_motion", { node_id: n.id });
    expect(r.error).toBe("not_top_level");
    expect(n.exportAsync).not.toHaveBeenCalled();
  });

  it("a frame without animation is not_animated", async () => {
    const n = animated({ width: 100, height: 100, exportAsync: vi.fn() });
    const r = await run("export_motion", { node_id: n.id });
    expect(r.error).toBe("not_animated");
  });

  it("an unknown node is not_found", async () => {
    const r = await run("export_motion", { node_id: "9:9" });
    expect(r.error).toBe("not_found");
  });

  it("imagesSupported false is daemon_too_old", async () => {
    const n = topFrame();
    const r = await run("export_motion", { node_id: n.id }, { imagesSupported: false });
    expect(r.error).toBe("daemon_too_old");
    expect(n.exportAsync).not.toHaveBeenCalled();
  });

  it("bytes over 50 MB are export_too_large", async () => {
    const n = topFrame(new Uint8Array(52428801));
    const r = await run("export_motion", { node_id: n.id });
    expect(r.error).toBe("export_too_large");
    expect(r._file).toBeUndefined();
  });

  it("Figma's 'Cannot export node as video' maps to not_animated", async () => {
    const n = topFrame();
    (n.exportAsync as any).mockRejectedValue(new Error("Cannot export node as video"));
    const r = await run("export_motion", { node_id: n.id });
    expect(r.error).toBe("not_animated");
    expect(typeof r._hint).toBe("string");
  });

  it("a rejected export is a coded export_failed", async () => {
    const n = topFrame();
    (n.exportAsync as any).mockRejectedValue(new Error("boom"));
    const r = await run("export_motion", { node_id: n.id });
    expect(r).toMatchObject({ error: "export_failed", reason: "boom" });
  });
});

describe("review fixes", () => {
  beforeEach(installMotion);

  function topFrame(props: Record<string, unknown> = {}): MockNode {
    return animated({
      width: 100,
      height: 100,
      exportAsync: vi.fn(async () => new Uint8Array([1, 2, 3, 4])),
      ...props,
    });
  }

  it("export_motion: a static frame with only the default 2 s timeline is not_animated", async () => {
    const n = topFrame({ timelines: [{ id: "t", duration: 2 }] });
    const r = await run("export_motion", { node_id: n.id });
    expect(r.error).toBe("not_animated");
    expect(typeof r._hint).toBe("string");
    expect(n.exportAsync).not.toHaveBeenCalled();
  });

  it("export_motion: animated child makes the frame exportable", async () => {
    const child = animated({
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 1, timelineOffset: 0 }],
    });
    const n = topFrame({ children: [m.addNode("FRAME", { children: [child] })] });
    const r = await run("export_motion", { node_id: n.id });
    expect(r.error).toBeUndefined();
    expect(r._file).toBeDefined();
  });

  it("animation only on a child that Figma refuses: says to animate the frame itself", async () => {
    const child = animated({
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 1, timelineOffset: 0 }],
    });
    const n = topFrame({
      children: [child],
      exportAsync: vi.fn(async () => {
        throw new Error("Video export failed");
      }),
    });
    const r = await run("export_motion", { node_id: n.id });
    expect(r.error).toBe("not_animated");
    expect(r.reason).toBe("Video export failed");
    expect(r._hint).toMatch(/frame itself/);
  });

  it("export_motion: reports progress and honours cancel", async () => {
    const n = topFrame({
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 0.5, timelineOffset: 0 }],
    });
    const progress = vi.fn();
    await run("export_motion", { node_id: n.id }, { progress });
    expect(progress.mock.calls[0]).toEqual([0, 2, "Rendering animation"]);
    expect(progress.mock.calls[1]).toEqual([1, 2, "Encoding"]);
    const r = await run("export_motion", { node_id: n.id }, { isCancelled: () => true });
    expect(r.error).toBe("cancelled");
    expect(r._file).toBeUndefined();
  });

  it("apply_animation_style validates every node before writing", async () => {
    const a = animated();
    const b = animated({ applyAnimationStyle: undefined });
    const r = await run("apply_animation_style", { node_ids: [a.id, b.id], style: "opacity" });
    expect(r.error).toBe("unsupported");
    expect(a.applyAnimationStyle).not.toHaveBeenCalled();
  });

  it("a mid-loop throw is apply_failed with the updated count", async () => {
    const a = animated();
    const b = animated({
      applyAnimationStyle: vi.fn(() => {
        throw new Error("top-level frame");
      }),
    });
    for (const op of ["apply_animation_style", "create_stagger"]) {
      const r = await run(op, { node_ids: [a.id, b.id], style: "opacity" });
      expect(r).toMatchObject({ error: "apply_failed", reason: "top-level frame", updated: 1 });
      expect(typeof r._hint).toBe("string");
    }
  });

  it("audit_motion: no easing is not bound and is counted separately", async () => {
    const n = animated({
      animationStyles: [{ type: "FIGMA", id: "a", name: "x", duration: 0.5, timelineOffset: 0 }],
    });
    const r = await run("audit_motion", { node_ids: [n.id] });
    expect(r.animated_nodes[0].easing_bound).toBe(false);
    expect(r.counts).toEqual({ animated: 1, unbound_easing: 0, no_easing: 1, top_level: 1 });
  });

  it("audit_motion counts nested fills/effects tracks", async () => {
    const kf = { keyframes: [{ timelinePosition: 0, easing: { type: "EASE_OUT" } }] };
    const n = animated({
      manualKeyframeTracks: {
        OPACITY: kf,
        fills: { 0: kf, 1: kf },
        effects: { 0: { RADIUS: kf, OFFSET_X: kf, properties: {} } },
      },
    });
    const r = await run("audit_motion", { node_ids: [n.id] });
    expect(r.animated_nodes[0].tracks).toBe(5);
  });

  it("set_keyframes loads the node's page first", async () => {
    const other = m.addPage("P2");
    const loadAsync = vi.fn(async () => {});
    other.loadAsync = loadAsync;
    const n = animated();
    n.parent = other;
    await run("set_keyframes", {
      node_id: n.id,
      field: "OPACITY",
      keyframes: '[{"t":0,"value":0},{"t":10,"value":1}]',
    });
    expect(loadAsync).toHaveBeenCalled();
  });

  it("guarded scan: scope page over 500 nodes needs confirm, then reports partial", async () => {
    const op = getOperation("audit_motion")!;
    for (let i = 0; i < 2100; i++) m.addNode("FRAME", { name: "F" + i });
    const guarded = await createOperationContextAsync({ scope: "page" }, "selection", {
      opName: "audit_motion",
    });
    expect(guarded.guard).toMatchObject({ requires_confirm: true });
    const ctx = await createOperationContextAsync(
      { scope: "page", confirm: true, scan_budget_ms: 0 },
      "selection",
      { opName: "audit_motion", isCancelled: () => true }
    );
    expect(ctx.guard).toBeUndefined();
    const r: any = await op.execute(ctx);
    expect(r.partial).toBe(true);
    expect(r.next_offset).toBeGreaterThan(0);
  });

  it("create_stagger: one TEXT node without text_stagger falls back to the style", async () => {
    m.figma.motion = { figmaAnimationStyles: () => [STYLES[0]] };
    const t = animated({ type: "TEXT" });
    const r = await run("create_stagger", { node_ids: [t.id], style: "opacity" });
    expect((t.applyAnimationStyle as any).mock.calls[0][0]).toBe("S:opacity");
    expect(r.updated).toBe(1);
  });
});

describe("review fix round 2", () => {
  beforeEach(installMotion);

  it("effect property tracks count; an empty properties entry does not", async () => {
    const kf = { keyframes: [{ timelinePosition: 0, easing: { type: "LINEAR" } }] };
    const n = animated({
      manualKeyframeTracks: {
        effects: { 0: { properties: {} }, 1: { RADIUS: kf, properties: { amount: kf } } },
      },
    });
    const r = await run("audit_motion", { node_ids: [n.id] });
    expect(r.animated_nodes[0].tracks).toBe(2);
    expect(r.animated_nodes[0].easing).toBe("LINEAR");
    const empty = animated({ manualKeyframeTracks: { effects: { 0: { properties: {} } } } });
    const e = await run("audit_motion", { node_ids: [empty.id] });
    expect(e.animated_nodes).toHaveLength(0);
  });

  it("the text_stagger fast path maps a throw to apply_failed", async () => {
    const t = animated({
      type: "TEXT",
      applyAnimationStyle: vi.fn(() => {
        throw new Error("nope");
      }),
    });
    const r = await run("create_stagger", { node_ids: [t.id], style: "opacity" });
    expect(r).toMatchObject({ error: "apply_failed", reason: "nope", updated: 0 });
  });
});
