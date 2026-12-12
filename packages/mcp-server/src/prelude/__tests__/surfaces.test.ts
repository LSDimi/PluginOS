import { describe, it, expect } from "vitest";
import vm from "node:vm";
import { wrapScript } from "../index.js";

function run(figma: object, userJs: string): Promise<unknown> {
  const ctx: Record<string, unknown> = { figma, console };
  vm.createContext(ctx);
  const { wrapped } = wrapScript(userJs);
  return vm.runInContext(`(async()=>{${wrapped}})()`, ctx) as Promise<unknown>;
}

describe("PluginOS.motion", () => {
  it("stagger sets timelineOffset in seconds from stepMs", async () => {
    const applied: unknown[][] = [];
    const mk = () => ({
      applyAnimationStyle: (id: string, cfg: unknown) => {
        applied.push([id, cfg]);
        return "a";
      },
    });
    const figma = { motion: { figmaAnimationStyles: () => [] } };
    const nodes = [mk(), mk(), mk()];
    const n = (await run(
      { ...figma, __n: nodes },
      `return PluginOS.motion.stagger(figma.__n, "sty", 80);`
    )) as number;
    expect(n).toBe(3);
    expect(applied.map((a) => a[0])).toEqual(["sty", "sty", "sty"]);
    const offsets = applied.map((a) => (a[1] as { timelineOffset: number }).timelineOffset);
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBeCloseTo(0.08);
    expect(offsets[2]).toBeCloseTo(0.16);
  });

  it("throws PLUGINOS_UNSUPPORTED without figma.motion", async () => {
    await expect(run({}, `return PluginOS.motion.stagger([], "x", 80);`)).rejects.toThrow(
      /^PLUGINOS_UNSUPPORTED/
    );
    await expect(run({}, `return PluginOS.motion.styles();`)).rejects.toThrow(
      /^PLUGINOS_UNSUPPORTED/
    );
  });

  it("stagger validates all nodes before applying any", async () => {
    const applied: string[] = [];
    const good = { applyAnimationStyle: () => applied.push("x") };
    await expect(
      run({ motion: {}, __n: [good, {}] }, `return PluginOS.motion.stagger(figma.__n, "sty", 80);`)
    ).rejects.toThrow(/^PLUGINOS_UNSUPPORTED/);
    expect(applied).toEqual([]);
  });

  it("styles accepts a Promise and returns a short name", async () => {
    const figma = {
      motion: {
        figmaAnimationStyles: () =>
          Promise.resolve([{ styleId: "s2", name: "motion.preset_name.opacity" }]),
      },
    };
    const out = await run(figma, `return PluginOS.motion.styles();`);
    expect(JSON.parse(JSON.stringify(out))).toEqual([
      { styleId: "s2", name: "motion.preset_name.opacity", short: "opacity" },
    ]);
  });

  it("styles lists styleId and name", async () => {
    const figma = {
      motion: { figmaAnimationStyles: () => [{ styleId: "s1", name: "Fade", props: {} }] },
    };
    const out = await run(figma, `return PluginOS.motion.styles();`);
    expect(JSON.parse(JSON.stringify(out))).toEqual([
      { styleId: "s1", name: "Fade", short: "Fade" },
    ]);
  });
});

describe("PluginOS.draw", () => {
  it("repeat calls transformGroup with a REPEAT modifier of the given count", async () => {
    const calls: unknown[][] = [];
    const parent = { id: "p" };
    const node = { parent };
    const figma = {
      transformGroup: (...a: unknown[]) => {
        calls.push(a);
        return { type: "TRANSFORM_GROUP" };
      },
      __node: { ...node, parent: { id: "p", children: [] } },
    };
    await run(
      figma,
      `return PluginOS.draw.repeat([figma.__node], { type: "radial", count: 6, spacing: 40 });`
    );
    expect(calls).toHaveLength(1);
    const mods = calls[0][3] as Record<string, unknown>[];
    expect(mods[0]).toMatchObject({ type: "REPEAT", repeatType: "RADIAL", count: 6, offset: 40 });
  });

  it("repeat defaults to a linear horizontal repeat", async () => {
    const calls: unknown[][] = [];
    const figma = {
      transformGroup: (...a: unknown[]) => {
        calls.push(a);
        return {};
      },
      __n: { parent: { children: [] } },
    };
    await run(figma, `return PluginOS.draw.repeat([figma.__n], {});`);
    expect((calls[0][3] as Record<string, unknown>[])[0]).toMatchObject({
      type: "REPEAT",
      repeatType: "LINEAR",
      axis: "HORIZONTAL",
      count: 3,
      // Same default as the create_repeat op (M5).
      offset: 16,
    });
  });

  it("repeat throws PLUGINOS_INVALID for empty nodes or parentless nodes", async () => {
    const figma = { transformGroup: () => ({}), __n: {} };
    await expect(run(figma, `return PluginOS.draw.repeat([], {});`)).rejects.toThrow(
      /^PLUGINOS_INVALID/
    );
    await expect(run(figma, `return PluginOS.draw.repeat([figma.__n], {});`)).rejects.toThrow(
      /^PLUGINOS_INVALID/
    );
  });

  it("repeat throws PLUGINOS_UNSUPPORTED without transformGroup", async () => {
    await expect(run({}, `return PluginOS.draw.repeat([{}], {});`)).rejects.toThrow(
      /^PLUGINOS_UNSUPPORTED/
    );
  });

  it("taper sets TAPER, or MIRRORED_TAPER when both", async () => {
    const a: Record<string, unknown> = { variableWidthStrokeProperties: null };
    const b: Record<string, unknown> = { variableWidthStrokeProperties: null };
    await run(
      { __a: a, __b: b },
      `PluginOS.draw.taper(figma.__a); PluginOS.draw.taper(figma.__b, true);`
    );
    expect(a.variableWidthStrokeProperties).toMatchObject({ widthProfile: "TAPER" });
    expect(b.variableWidthStrokeProperties).toMatchObject({ widthProfile: "MIRRORED_TAPER" });
  });

  it("taper throws PLUGINOS_UNSUPPORTED on nodes without strokes support", async () => {
    await expect(run({ __a: {} }, `PluginOS.draw.taper(figma.__a);`)).rejects.toThrow(
      /^PLUGINOS_UNSUPPORTED/
    );
  });
});

describe("PluginOS.shader", () => {
  it("imports before applying an effect shader", async () => {
    const calls: string[] = [];
    const node: Record<string, unknown> = { effects: [] };
    Object.defineProperty(node, "effects", {
      get: () => [],
      set: (v) => calls.push("effects:" + JSON.stringify(v)),
    });
    const figma = {
      importShaderById: async (id: string) => {
        calls.push("import:" + id);
        return { id, type: "effect", propertyDefinitions: { a: { name: "A", type: "NUMBER" } } };
      },
      __n: node,
    };
    await run(figma, `await PluginOS.shader.apply(figma.__n, "sh1", { a: 1 });`);
    expect(calls[0]).toBe("import:sh1");
    expect(calls[1]).toContain('"type":"SHADER"');
    expect(calls[1]).toContain('"id":"sh1"');
  });

  it("applies a fill shader via setFillsAsync", async () => {
    const calls: string[] = [];
    const node = {
      fills: [],
      setFillsAsync: async (v: unknown) => calls.push("fills:" + JSON.stringify(v)),
    };
    const figma = {
      importShaderById: async () => ({ id: "f1", type: "fill" }),
      __n: node,
    };
    await run(figma, `await PluginOS.shader.apply(figma.__n, "f1");`);
    expect(calls[0]).toContain('"type":"SHADER"');
  });

  async function shaderProps(defs: object, props: string) {
    let got: unknown;
    const node = {
      get effects() {
        return [];
      },
      set effects(v: unknown) {
        got = v;
      },
    };
    const figma = {
      importShaderById: async () => ({ type: "effect", propertyDefinitions: defs }),
      __n: node,
    };
    await run(figma, `await PluginOS.shader.apply(figma.__n, "sh", ${props});`);
    return (got as { properties: unknown }[])[0].properties;
  }

  it("maps property names to ids from the definitions object", async () => {
    const defs = { p1: { name: "Speed", type: "NUMBER" } };
    expect(await shaderProps(defs, "{ Speed: 2 }")).toEqual({ p1: 2 });
    expect(await shaderProps(defs, "{ p1: 3 }")).toEqual({ p1: 3 });
  });

  it("throws on an unknown property key", async () => {
    const defs = { p1: { name: "Speed", type: "NUMBER" } };
    await expect(shaderProps(defs, "{ Nope: 1 }")).rejects.toThrow(
      /^PLUGINOS_UNSUPPORTED: unknown shader property 'Nope'; known: Speed/
    );
  });

  it("throws PLUGINOS_UNSUPPORTED without importShaderById", async () => {
    await expect(run({}, `await PluginOS.shader.apply({}, "x");`)).rejects.toThrow(
      /^PLUGINOS_UNSUPPORTED/
    );
  });
});
