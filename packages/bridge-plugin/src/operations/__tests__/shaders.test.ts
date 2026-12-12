import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installMockFigma, type MockFigma } from "../../__tests__/helpers/mock-figma";
import { dispatchRunOperation } from "../../dispatch";
import "../index"; // self-register all ops

const SESSION = { id: "s-shaders", label: "Claude" };
const env = { isHidden: () => false };
let seq = 0;
let m: MockFigma;

async function run(operation: string, params: Record<string, unknown>): Promise<any> {
  const out = await dispatchRunOperation(
    { id: `r${++seq}`, type: "run_operation", operation, params, session: SESSION },
    env
  );
  if (!out.success) throw new Error(out.error);
  return out.result;
}

const GLOW = {
  id: "shader-glow",
  name: "Glow",
  type: "effect",
  imported: false,
  propertyDefinitions: {
    "def-1": { name: "Intensity", type: "NUMBER", defaultValue: 0.5 },
    "def-2": { name: "Tint", type: "COLOR" },
  },
};
const NOISE = {
  id: "shader-noise",
  name: "Noise",
  type: "fill",
  imported: true,
  propertyDefinitions: { "def-9": { name: "Scale", type: "NUMBER", defaultValue: 2 } },
};

beforeEach(() => {
  m = installMockFigma();
});

describe("list_shaders", () => {
  it("returns unsupported when listAvailableShaders is missing", async () => {
    const out = await run("list_shaders", {});
    expect(out.error).toBe("unsupported");
    expect(out._hint).toBeDefined();
  });

  it("lists a fill shader with its properties", async () => {
    m.figma.listAvailableShaders = async () => [NOISE, GLOW];
    const out = await run("list_shaders", { type: "fill" });
    expect(out.total).toBe(1);
    expect(out.shaders).toEqual([
      {
        id: "shader-noise",
        name: "Noise",
        type: "fill",
        imported: true,
        properties: [{ name: "Scale", type: "NUMBER", default: 2 }],
      },
    ]);
  });

  it("lists everything without a type filter", async () => {
    m.figma.listAvailableShaders = async () => [NOISE, GLOW];
    const out = await run("list_shaders", {});
    expect(out.total).toBe(2);
    expect(out.shaders[1].properties).toEqual([
      { name: "Intensity", type: "NUMBER", default: 0.5 },
      { name: "Tint", type: "COLOR" },
    ]);
  });

  describe("when Figma never answers", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("returns unsupported after 8000 ms", async () => {
      m.figma.listAvailableShaders = () => new Promise(() => {});
      const pending = run("list_shaders", {});
      await vi.advanceTimersByTimeAsync(8000);
      const out = await pending;
      expect(out.error).toBe("unsupported");
      expect(out.reason).toBe("Figma did not return the shader list in time");
    });
  });
});

describe("apply_shader", () => {
  it("imports the shader before setting the effect and maps property names to ids", async () => {
    const order: string[] = [];
    m.figma.importShaderById = async (id: string) => {
      order.push("import:" + id);
      return GLOW;
    };
    const node = m.addNode("FRAME", {});
    const existing = { type: "DROP_SHADOW", visible: true };
    let stored: any[] = [existing];
    Object.defineProperty(node, "effects", {
      get: () => stored,
      set: (v) => {
        order.push("set-effects");
        stored = v;
      },
      configurable: true,
    });
    const out = await run("apply_shader", {
      node_ids: [node.id],
      shader_id: "shader-glow",
      properties: JSON.stringify({ Intensity: 0.9, "def-2": { r: 1, g: 0, b: 0, a: 1 } }),
    });
    expect(out).toMatchObject({ updated: 1, shader: "Glow" });
    expect(order).toEqual(["import:shader-glow", "set-effects"]);
    expect(stored).toHaveLength(2);
    expect(stored[0]).toBe(existing);
    expect(stored[1]).toMatchObject({
      type: "SHADER",
      id: "shader-glow",
      visible: true,
      properties: { "def-1": 0.9, "def-2": { r: 1, g: 0, b: 0, a: 1 } },
    });
  });

  it("replaces fills with one SHADER fill for a fill shader", async () => {
    m.figma.importShaderById = async () => NOISE;
    const node = m.addNode("RECTANGLE", {});
    const out = await run("apply_shader", { node_ids: [node.id], shader_id: "shader-noise" });
    expect(out.updated).toBe(1);
    expect(node.fills).toHaveLength(1);
    expect(node.fills[0]).toMatchObject({ type: "SHADER", id: "shader-noise" });
  });

  it("rejects a target that conflicts with the shader type before touching anything", async () => {
    m.figma.importShaderById = async () => NOISE;
    const node = m.addNode("RECTANGLE", {});
    const fillsBefore = node.fills;
    const out = await run("apply_shader", {
      node_ids: [node.id],
      shader_id: "shader-noise",
      target: "effect",
    });
    expect(out.error).toBe("invalid_param");
    expect(out.param).toBe("target");
    expect(node.fills).toBe(fillsBefore);
    expect(node.effects).toEqual([]);
  });

  it("honours a target that matches the shader type", async () => {
    m.figma.importShaderById = async () => GLOW;
    const node = m.addNode("RECTANGLE", {});
    await run("apply_shader", { node_ids: [node.id], shader_id: "shader-glow", target: "effect" });
    expect(node.effects[0]).toMatchObject({ type: "SHADER", id: "shader-glow" });
  });

  it("returns invalid_param (node_ids) before importing when no node can take the shader", async () => {
    let imported = 0;
    m.figma.importShaderById = async () => {
      imported++;
      return GLOW;
    };
    const out = await run("apply_shader", { node_ids: ["9:999"], shader_id: "shader-glow" });
    expect(out.error).toBe("invalid_param");
    expect(out.param).toBe("node_ids");
    expect(imported).toBe(0);
  });

  it("returns apply_failed with the failing node and the count updated so far", async () => {
    m.figma.importShaderById = async () => GLOW;
    const a = m.addNode("FRAME", {});
    const b = m.addNode("FRAME", {});
    Object.defineProperty(b, "effects", {
      get: () => [],
      set: () => {
        throw new Error("boom");
      },
      configurable: true,
    });
    let commits = 0;
    m.figma.commitUndo = () => {
      commits++;
    };
    const out = await run("apply_shader", { node_ids: [a.id, b.id], shader_id: "shader-glow" });
    expect(out).toMatchObject({ error: "apply_failed", node_id: b.id, reason: "boom", updated: 1 });
    expect(out._hint).toContain("revert");
    expect(commits).toBe(1);
    expect(a.effects).toHaveLength(1);
  });

  it("returns shader_import_failed for an import rejection", async () => {
    m.figma.importShaderById = async () => {
      throw new Error("denied");
    };
    const node = m.addNode("FRAME", {});
    const out = await run("apply_shader", { node_ids: [node.id], shader_id: "s-x" });
    expect(out).toMatchObject({
      error: "shader_import_failed",
      shader_id: "s-x",
      reason: "denied",
    });
    expect(out._hint).toBeDefined();
  });

  it("returns shader_not_found when the shader list lacks the id", async () => {
    m.figma.importShaderById = async () => {
      throw new Error("nope");
    };
    m.figma.listAvailableShaders = async () => [GLOW];
    const node = m.addNode("FRAME", {});
    const out = await run("apply_shader", { node_ids: [node.id], shader_id: "s-missing" });
    expect(out.error).toBe("shader_not_found");
    expect(out.shader_id).toBe("s-missing");
  });

  it("records effects and fills in the journal so revert restores them", async () => {
    m.figma.importShaderById = async (id: string) => (id === "shader-glow" ? GLOW : NOISE);
    const a = m.addNode("FRAME", {});
    const b = m.addNode("RECTANGLE", {});
    const fillsBefore = b.fills;
    await run("apply_shader", { node_ids: [a.id], shader_id: "shader-glow" });
    await run("apply_shader", { node_ids: [b.id], shader_id: "shader-noise" });
    expect(a.effects).toHaveLength(1);
    expect(b.fills[0].type).toBe("SHADER");
    await run("revert", { last: 2 });
    expect(a.effects).toEqual([]);
    expect(b.fills).toEqual(fillsBefore);
  });

  it("returns unsupported when the import never resolves", async () => {
    vi.useFakeTimers();
    try {
      m.figma.importShaderById = () => new Promise(() => {});
      const node = m.addNode("FRAME", {});
      const pending = run("apply_shader", { node_ids: [node.id], shader_id: "shader-glow" });
      await vi.advanceTimersByTimeAsync(8000);
      const out = await pending;
      expect(out.error).toBe("unsupported");
      expect(node.effects).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns invalid_param listing valid names for an unknown property, changing nothing", async () => {
    m.figma.importShaderById = async () => GLOW;
    const node = m.addNode("FRAME", {});
    const out = await run("apply_shader", {
      node_ids: [node.id],
      shader_id: "shader-glow",
      properties: JSON.stringify({ Bogus: 1 }),
    });
    expect(out.error).toBe("invalid_param");
    expect(out.param).toBe("properties");
    expect(out.reason).toContain("Bogus");
    expect(out.reason).toContain("Intensity");
    expect(out.reason).toContain("Tint");
    expect(node.effects).toEqual([]);
  });

  it("returns invalid_param for malformed properties JSON", async () => {
    m.figma.importShaderById = async () => GLOW;
    const node = m.addNode("FRAME", {});
    const out = await run("apply_shader", {
      node_ids: [node.id],
      shader_id: "shader-glow",
      properties: "{",
    });
    expect(out.error).toBe("invalid_param");
  });

  it("returns unsupported when importShaderById is missing", async () => {
    const node = m.addNode("FRAME", {});
    const out = await run("apply_shader", { node_ids: [node.id], shader_id: "x" });
    expect(out.error).toBe("unsupported");
    expect(node.effects).toEqual([]);
  });

  it("returns a plan for 26 nodes and changes nothing", async () => {
    let imported = 0;
    m.figma.importShaderById = async () => {
      imported++;
      return GLOW;
    };
    const nodes = Array.from({ length: 26 }, () => m.addNode("FRAME", {}));
    const out = await run("apply_shader", {
      node_ids: nodes.map((n) => n.id),
      shader_id: "shader-glow",
    });
    expect(out._plan).toBeDefined();
    expect(out._plan.nodeIds).toHaveLength(26);
    expect(imported).toBe(0);
    expect(nodes.every((n) => n.effects.length === 0)).toBe(true);
  });
});

describe("audit_shader_usage", () => {
  it("counts two nodes using one shader", async () => {
    const a = m.addNode("FRAME", { effects: [{ type: "SHADER", id: "shader-glow" }] });
    const b = m.addNode("RECTANGLE", { fills: [{ type: "SHADER", id: "shader-glow" }] });
    const c = m.addNode("RECTANGLE", {});
    const out = await run("audit_shader_usage", { node_ids: [a.id, b.id, c.id] });
    expect(out.total_uses).toBe(2);
    expect(out.shaders).toEqual([{ id: "shader-glow", uses: 2, nodes: [a.id, b.id] }]);
    expect(typeof out.summary).toBe("string");
  });

  it("live shape: shader items carry only id and properties; the result keys by id", async () => {
    const a = m.addNode("FRAME", {
      effects: [{ type: "SHADER", id: "shader-glow", visible: true, properties: { "def-1": 1 } }],
    });
    const out = await run("audit_shader_usage", { node_ids: [a.id] });
    expect(Object.keys(out.shaders[0]).sort()).toEqual(["id", "nodes", "uses"]);
    const { getOperation } = await import("../registry");
    expect(getOperation("audit_shader_usage")!.manifest.returns).not.toMatch(/name\?/);
  });

  it("tolerates figma.mixed fills and unknown paint types", async () => {
    const a = m.addNode("TEXT", { fills: m.figma.mixed, strokes: [{ type: "SOLID" }] });
    const out = await run("audit_shader_usage", { node_ids: [a.id] });
    expect(out.total_uses).toBe(0);
    expect(out.shaders).toEqual([]);
  });

  it("caps the node list at 20 per shader", async () => {
    const nodes = Array.from({ length: 30 }, () =>
      m.addNode("FRAME", { effects: [{ type: "SHADER", id: "s1" }] })
    );
    const out = await run("audit_shader_usage", { node_ids: nodes.map((n) => n.id) });
    expect(out.shaders[0].uses).toBe(30);
    expect(out.shaders[0].nodes).toHaveLength(20);
  });
});
