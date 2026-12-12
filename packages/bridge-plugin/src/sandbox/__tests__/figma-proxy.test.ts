import { describe, it, expect, vi } from "vitest";
import { createSandbox, type Recorder } from "../figma-proxy";

let seq = 0;
function makeNode(type: string, extra: Record<string, unknown> = {}): any {
  const node: any = {
    id: `${++seq}:1`,
    type,
    name: `${type} ${seq}`,
    x: 0,
    fills: [],
    children: [] as any[],
    parent: null,
    pluginData: {} as Record<string, string>,
    appendChild(child: any) {
      this.children.push(child);
      child.parent = this;
    },
    insertChild(i: number, child: any) {
      this.children.splice(i, 0, child);
      child.parent = this;
    },
    remove() {
      this.removed = true;
    },
    findAll(cb?: (n: any) => boolean) {
      return cb ? this.children.filter(cb) : this.children.slice();
    },
    getPluginData(k: string) {
      return this.pluginData[k] ?? "";
    },
    setPluginData(k: string, v: string) {
      this.pluginData[k] = v;
    },
    async setFillStyleIdAsync(id: string) {
      this.fillStyleId = id;
    },
    async loadAsync() {
      this.loaded = true;
    },
    async exportAsync() {
      return new Uint8Array([1, 2, 3]);
    },
    ...extra,
  };
  return node;
}

function makeFigma() {
  const page = makeNode("PAGE", { selection: [] as any[] });
  const other = makeNode("PAGE", { selection: [] as any[] });
  const root = makeNode("DOCUMENT", { children: [page, other] });
  const rect = makeNode("RECTANGLE");
  page.appendChild(rect);
  const mixed = Symbol("mixed");
  const real: any = {
    mixed,
    root,
    currentPage: page,
    viewport: {
      center: { x: 0, y: 0 },
      zoom: 1,
      scrollAndZoomIntoView: vi.fn(),
    },
    setCurrentPageAsync: vi.fn(async (p: any) => {
      real.currentPage = p;
    }),
    createRectangle: vi.fn(() => makeNode("RECTANGLE")),
    createFrame: vi.fn(() => makeNode("FRAME")),
    getNodeByIdAsync: vi.fn(async (id: string) => (id === rect.id ? rect : null)),
    loadFontAsync: vi.fn(async () => undefined),
  };
  return { real, page, other, root, rect };
}

const FOCUS = /^PLUGINOS_FOCUS_GUARD/;
const RO = /^PLUGINOS_READ_ONLY/;

describe("focus guard", () => {
  it("blocks the four focus calls when allowFocus is false", async () => {
    const { real, other } = makeFigma();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false }) as any;
    expect(() => figma.setCurrentPageAsync(other)).toThrow(FOCUS);
    expect(() => {
      figma.currentPage = other;
    }).toThrow(FOCUS);
    expect(() => {
      figma.viewport.center = { x: 5, y: 5 };
    }).toThrow(FOCUS);
    expect(() => {
      figma.viewport.zoom = 2;
    }).toThrow(FOCUS);
    expect(() => figma.viewport.scrollAndZoomIntoView([other])).toThrow(FOCUS);
    expect(() => {
      figma.currentPage.selection = [];
    }).toThrow(FOCUS);
    expect(real.setCurrentPageAsync).not.toHaveBeenCalled();
    expect(real.viewport.scrollAndZoomIntoView).not.toHaveBeenCalled();
    expect(real.viewport.zoom).toBe(1);
    expect(real.currentPage).not.toBe(other);
  });

  it("passes the focus calls through (unwrapped) when allowFocus is true", async () => {
    const { real, other, rect } = makeFigma();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: true }) as any;
    const p = figma.root.children[1];
    await figma.setCurrentPageAsync(p);
    expect(real.setCurrentPageAsync).toHaveBeenCalledWith(other);
    figma.currentPage = p;
    expect(real.currentPage).toBe(other);
    figma.viewport.zoom = 2;
    expect(real.viewport.zoom).toBe(2);
    figma.viewport.center = { x: 1, y: 1 };
    expect(real.viewport.center).toEqual({ x: 1, y: 1 });
    figma.viewport.scrollAndZoomIntoView([p]);
    expect(real.viewport.scrollAndZoomIntoView).toHaveBeenCalledWith([other]);
    const r = await figma.getNodeByIdAsync(rect.id);
    figma.currentPage.selection = [r];
    expect(other.selection[0]).toBe(rect);
  });
});

describe("read-only mode", () => {
  it("blocks property sets and write methods", async () => {
    const { real, rect } = makeFigma();
    const { figma } = createSandbox(real, { readOnly: true, allowFocus: false }) as any;
    const node = figma.currentPage.children[0];
    expect(() => {
      node.name = "x";
    }).toThrow(RO);
    expect(() => {
      node.somethingElse = 1;
    }).toThrow(RO);
    expect(rect.name).not.toBe("x");
    expect(() => figma.createRectangle()).toThrow(RO);
    expect(() => figma.createFrame()).toThrow(RO);
    expect(() => node.remove()).toThrow(RO);
    expect(() => figma.currentPage.appendChild(node)).toThrow(RO);
    expect(() => figma.currentPage.insertChild(0, node)).toThrow(RO);
    expect(() => node.setPluginData("k", "v")).toThrow(RO);
    expect(() => node.setFillStyleIdAsync("S:1")).toThrow(RO);
    expect(real.createRectangle).not.toHaveBeenCalled();
    expect(rect.removed).toBeUndefined();
    expect(rect.pluginData.k).toBeUndefined();
  });

  it("still allows reads: findAll, getNodeByIdAsync, loadAsync, exportAsync, getPluginData, loadFontAsync", async () => {
    const { real, rect, page } = makeFigma();
    const { figma } = createSandbox(real, { readOnly: true, allowFocus: false }) as any;
    const all = figma.currentPage.findAll((n: any) => n.type === "RECTANGLE");
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(rect.id);
    const n = await figma.getNodeByIdAsync(rect.id);
    expect(n.id).toBe(rect.id);
    expect(n.type).toBe("RECTANGLE");
    await figma.currentPage.loadAsync();
    expect(page.loaded).toBe(true);
    const bytes = await n.exportAsync();
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(n.getPluginData("missing")).toBe("");
    await figma.loadFontAsync({ family: "Inter", style: "Regular" });
    expect(real.loadFontAsync).toHaveBeenCalled();
  });

  it("findAll callbacks see wrapped nodes, so writes inside them are blocked too", () => {
    const { real } = makeFigma();
    const { figma } = createSandbox(real, { readOnly: true, allowFocus: false }) as any;
    expect(() =>
      figma.currentPage.findAll((n: any) => {
        n.name = "sneaky";
        return true;
      })
    ).toThrow(RO);
  });
});

describe("wrapping", () => {
  it("parent.appendChild(proxiedChild) passes the real child to the real API", () => {
    const { real, page } = makeFigma();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false }) as any;
    const spy = vi.spyOn(page, "appendChild");
    const child = figma.createFrame();
    figma.currentPage.appendChild(child);
    const realChild = real.createFrame.mock.results[0].value;
    expect(spy).toHaveBeenCalledWith(realChild);
    expect(page.children).toContain(realChild);
  });

  it("caches wrappers, keeps figma.mixed identity, and unwrap returns the real node", () => {
    const { real, rect } = makeFigma();
    const { figma, unwrap } = createSandbox(real, { readOnly: false, allowFocus: false }) as any;
    const a = figma.currentPage.children[0];
    const b = figma.currentPage.children[0];
    expect(a).toBe(b);
    expect(a).not.toBe(rect);
    expect(unwrap(a)).toBe(rect);
    expect(figma.mixed).toBe(real.mixed);
    expect(a.parent).toBe(figma.currentPage);
    expect("fills" in a).toBe(true);
  });
});

describe("recorder", () => {
  function mockRecorder(): Recorder & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      before: vi.fn((node: any, prop: string) => {
        calls.push(`before:${node.id}:${prop}:${String(node[prop])}`);
      }),
      created: vi.fn((id: string) => {
        calls.push(`created:${id}`);
      }),
      removed: vi.fn((node: any) => {
        calls.push(`removed:${node.id}`);
      }),
    };
  }

  it("calls before(node, prop) once per node per prop, before the first write", () => {
    const { real, rect } = makeFigma();
    const recorder = mockRecorder();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false, recorder }) as any;
    const n = figma.currentPage.children[0];
    n.x = 10;
    n.x = 20;
    n.name = "a";
    expect(recorder.before).toHaveBeenCalledTimes(2);
    expect(recorder.before).toHaveBeenNthCalledWith(1, rect, "x");
    // recorded the pre-write value
    expect(recorder.calls[0]).toBe(`before:${rect.id}:x:0`);
    expect(rect.x).toBe(20);
  });

  it("does not call before() for non-journaled props", () => {
    const { real } = makeFigma();
    const recorder = mockRecorder();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false, recorder }) as any;
    figma.currentPage.children[0].clipsContent = true;
    expect(recorder.before).not.toHaveBeenCalled();
  });

  it("reports created and removed nodes", () => {
    const { real, rect } = makeFigma();
    const recorder = mockRecorder();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false, recorder }) as any;
    const f = figma.createFrame();
    expect(recorder.created).toHaveBeenCalledWith(f.id, expect.objectContaining({ id: f.id }));
    figma.currentPage.children[0].remove();
    expect(recorder.removed).toHaveBeenCalledWith(rect);
  });
});

describe("evaluation shape with the execute_figma prelude", () => {
  it("prelude helpers work through the proxy passed in as `figma`", async () => {
    const { PRELUDE_SOURCE } = await import("../../../../mcp-server/src/prelude/source");
    const { real, page } = makeFigma();
    real.createText = vi.fn(() => makeNode("TEXT", { width: 40, height: 10 }));
    const recorder = {
      before: vi.fn(),
      created: vi.fn(),
      removed: vi.fn(),
    };
    const sandbox = createSandbox(real, { readOnly: false, allowFocus: false, recorder });
    const user = `
      const t = await PluginOS.createStyledText({ family: "Inter", size: 12, characters: "Hi", name: "Label" });
      const place = PluginOS.tileTopLevel(figma.currentPage, { cols: 2 });
      place(t);
      return t;
    `;
    // Same shape code.ts evaluates: (async function(figma) { <prelude + code> })(sandbox.figma)
    const run = (0, eval)(`(async function(figma) {\n${PRELUDE_SOURCE}${user}\n})`);
    const result: any = await run(sandbox.figma);
    const realText = sandbox.unwrap(result) as any;
    expect(realText).not.toBe(result);
    expect(realText.characters).toBe("Hi");
    expect(realText.name).toBe("Label");
    expect(page.children).toContain(realText);
    expect(real.loadFontAsync).toHaveBeenCalled();
    expect(recorder.created).toHaveBeenCalledWith(realText.id, realText);
    expect(recorder.before).toHaveBeenCalledWith(realText, "characters");
  });

  it("a readOnly run of a writing prelude helper fails with PLUGINOS_READ_ONLY", async () => {
    const { PRELUDE_SOURCE } = await import("../../../../mcp-server/src/prelude/source");
    const { real } = makeFigma();
    real.createText = vi.fn(() => makeNode("TEXT"));
    const sandbox = createSandbox(real, { readOnly: true, allowFocus: false });
    const run = (0, eval)(
      `(async function(figma) {\n${PRELUDE_SOURCE}return PluginOS.createStyledText({ family: "Inter", size: 12, characters: "x" });\n})`
    );
    await expect(run(sandbox.figma)).rejects.toThrow(RO);
    expect(real.createText).not.toHaveBeenCalled();
  });
});

describe("fix round 1", () => {
  function makeVariables() {
    const variable: any = {
      id: "VariableID:1:1",
      name: "color/bg",
      resolvedType: "COLOR",
      valuesByMode: {},
      setValueForMode: vi.fn(),
      remove: vi.fn(),
    };
    const collection: any = {
      id: "VariableCollectionId:1:0",
      name: "Tokens",
      variableIds: [variable.id],
      modes: [{ modeId: "1:0", name: "Light" }],
      addMode: vi.fn(),
      renameMode: vi.fn(),
    };
    return { variable, collection };
  }

  function figmaWithVariables() {
    const base = makeFigma();
    const v = makeVariables();
    base.real.variables = {
      getLocalVariablesAsync: vi.fn(async () => [v.variable]),
      getLocalVariableCollectionsAsync: vi.fn(async () => [v.collection]),
      getVariableByIdAsync: vi.fn(async () => v.variable),
    };
    return { ...base, ...v };
  }

  it("read-only blocks writes on variables and variable collections", async () => {
    const { real, variable, collection } = figmaWithVariables();
    const { figma } = createSandbox(real, { readOnly: true, allowFocus: false }) as any;
    const [v] = await figma.variables.getLocalVariablesAsync();
    const [c] = await figma.variables.getLocalVariableCollectionsAsync();
    expect(v.name).toBe("color/bg");
    expect(v.resolvedType).toBe("COLOR");
    expect(c.variableIds).toEqual([variable.id]);
    expect(() => {
      v.name = "x";
    }).toThrow(RO);
    expect(() => v.setValueForMode("1:0", { r: 0, g: 0, b: 0 })).toThrow(RO);
    expect(() => v.remove()).toThrow(RO);
    expect(() => c.addMode("Dark")).toThrow(RO);
    expect(() => c.renameMode("1:0", "Day")).toThrow(RO);
    expect(variable.name).toBe("color/bg");
    expect(variable.setValueForMode).not.toHaveBeenCalled();
    expect(variable.remove).not.toHaveBeenCalled();
    expect(collection.addMode).not.toHaveBeenCalled();
    expect(collection.renameMode).not.toHaveBeenCalled();
  });

  it("variables are not reported to the recorder (node-only)", async () => {
    const { real, variable } = figmaWithVariables();
    const recorder = { before: vi.fn(), created: vi.fn(), removed: vi.fn() };
    const { figma, unwrap } = createSandbox(real, {
      readOnly: false,
      allowFocus: false,
      recorder,
    }) as any;
    const v = await figma.variables.getVariableByIdAsync(variable.id);
    expect(unwrap(v)).toBe(variable);
    v.name = "renamed";
    v.remove();
    expect(variable.name).toBe("renamed");
    expect(variable.remove).toHaveBeenCalled();
    expect(recorder.before).not.toHaveBeenCalled();
    expect(recorder.removed).not.toHaveBeenCalled();
  });

  it("read-only blocks add*/edit*/rename* methods", () => {
    const { real, rect } = makeFigma();
    Object.assign(rect, {
      addComponentProperty: vi.fn(),
      editComponentProperty: vi.fn(),
      addDevResourceAsync: vi.fn(async () => undefined),
      editDevResourceAsync: vi.fn(async () => undefined),
    });
    const { figma } = createSandbox(real, { readOnly: true, allowFocus: false }) as any;
    const n = figma.currentPage.children[0];
    expect(() => n.addComponentProperty("Label", "TEXT", "x")).toThrow(RO);
    expect(() => n.editComponentProperty("Label#1", { name: "y" })).toThrow(RO);
    expect(() => n.addDevResourceAsync("https://example.com")).toThrow(RO);
    expect(() => n.editDevResourceAsync("https://example.com", {})).toThrow(RO);
    expect(rect.addComponentProperty).not.toHaveBeenCalled();
    expect(rect.editDevResourceAsync).not.toHaveBeenCalled();
  });

  it("returns the real value for non-configurable, non-writable properties (Proxy invariant)", () => {
    const { real, rect } = makeFigma();
    const frozenChild = makeNode("FRAME");
    const frozenFn = function () {
      return 1;
    };
    Object.defineProperty(rect, "pinned", {
      value: frozenChild,
      writable: false,
      configurable: false,
      enumerable: true,
    });
    Object.defineProperty(rect, "pinnedFn", {
      value: frozenFn,
      writable: false,
      configurable: false,
    });
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false }) as any;
    const n = figma.currentPage.children[0];
    expect(n.pinned).toBe(frozenChild);
    expect(n.pinnedFn).toBe(frozenFn);
  });

  it("records removed only after the real remove() succeeds", () => {
    const { real, rect } = makeFigma();
    rect.remove = () => {
      throw new Error("locked");
    };
    const recorder = { before: vi.fn(), created: vi.fn(), removed: vi.fn() };
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false, recorder }) as any;
    expect(() => figma.currentPage.children[0].remove()).toThrow("locked");
    expect(recorder.removed).not.toHaveBeenCalled();
  });
});

// Fix round 2: mirrors the on-device probe (figma-object-shape.md). The real
// `figma` is frozen; methods, viewport, ui and clientStorage are own
// non-configurable non-writable data props; currentPage/variables/root/mixed are
// non-configurable accessors. Nodes are frozen with only `id` own.
describe("frozen figma (real object shape)", () => {
  const ACCESSORS = [
    "type",
    "name",
    "x",
    "y",
    "width",
    "height",
    "fills",
    "parent",
    "children",
    "characters",
    "fontName",
    "fontSize",
    "selection",
  ];
  const state = new WeakMap<object, Record<string, any>>();
  const proto: any = {};
  for (const k of ACCESSORS) {
    Object.defineProperty(proto, k, {
      get() {
        return state.get(this)![k];
      },
      set(v) {
        if (k === "type" || k === "parent" || k === "children")
          throw new Error(`${k} is read-only`);
        state.get(this)![k] = v;
      },
    });
  }
  Object.assign(proto, {
    appendChild(child: any) {
      state.get(this)!.children.push(child);
      state.get(child)!.parent = this;
    },
    remove() {
      state.get(this)!.removed = true;
    },
    findAll(cb?: (n: any) => boolean) {
      const kids = state.get(this)!.children;
      return cb ? kids.filter(cb) : kids.slice();
    },
    getPluginData() {
      return "";
    },
    setPluginData(k: string, v: string) {
      state.get(this)![`pd:${k}`] = v;
    },
    async loadAsync() {
      state.get(this)!.loaded = true;
    },
  });
  Object.freeze(proto);

  let n = 0;
  function frozenNode(type: string, extra: Record<string, any> = {}): any {
    const node = Object.create(proto, {
      id: { value: `F${++n}:1`, enumerable: true, writable: false, configurable: false },
    });
    state.set(node, {
      type,
      name: type,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      fills: [],
      parent: null,
      children: [],
      selection: [],
      ...extra,
    });
    return Object.freeze(node);
  }
  const stateOf = (node: any) => state.get(node)!;

  function frozenFigma() {
    const page = frozenNode("PAGE");
    const other = frozenNode("PAGE");
    const root = frozenNode("DOCUMENT", { children: [page, other] });
    const rect = frozenNode("RECTANGLE");
    page.appendChild(rect);
    const vp = { center: { x: 0, y: 0 }, zoom: 1 };
    const scroll = vi.fn();
    const viewport = Object.freeze(
      Object.defineProperties(
        {},
        {
          center: { get: () => vp.center, set: (v) => (vp.center = v), enumerable: true },
          zoom: { get: () => vp.zoom, set: (v) => (vp.zoom = v), enumerable: true },
          scrollAndZoomIntoView: { value: scroll, enumerable: true },
        }
      )
    );
    let current = page;
    const mixed = Symbol("mixed");
    const variables = Object.freeze({ getLocalVariablesAsync: vi.fn(async () => []) });
    const calls = {
      createFrame: vi.fn(() => frozenNode("FRAME")),
      createText: vi.fn(() => frozenNode("TEXT", { width: 40 })),
      setCurrentPageAsync: vi.fn(async (p: any) => {
        current = p;
      }),
      loadFontAsync: vi.fn(async () => undefined),
      getNodeByIdAsync: vi.fn(async (id: string) => (id === rect.id ? rect : null)),
    };
    const data = (value: unknown) => ({ value, enumerable: true });
    const real = Object.freeze(
      Object.defineProperties(
        {},
        {
          viewport: data(viewport),
          ui: data(Object.freeze({ postMessage: vi.fn() })),
          clientStorage: data(Object.freeze({ setAsync: vi.fn(), getAsync: vi.fn() })),
          createFrame: data(calls.createFrame),
          createText: data(calls.createText),
          setCurrentPageAsync: data(calls.setCurrentPageAsync),
          loadFontAsync: data(calls.loadFontAsync),
          getNodeByIdAsync: data(calls.getNodeByIdAsync),
          currentPage: {
            get: () => current,
            set: (p) => {
              current = p;
            },
            enumerable: true,
          },
          variables: { get: () => variables, enumerable: true },
          root: { get: () => root, enumerable: true },
          mixed: { get: () => mixed, enumerable: true },
        }
      )
    ) as any;
    return { real, page, other, rect, vp, scroll, calls, mixed };
  }

  it("the mock really is frozen like Figma's", () => {
    const { real, rect } = frozenFigma();
    expect(Object.isFrozen(real)).toBe(true);
    expect(Object.isFrozen(rect)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(real, "createFrame")!.configurable).toBe(false);
    expect(Object.getOwnPropertyNames(rect)).toEqual(["id"]);
  });

  it("all four focus guards throw", async () => {
    const { real, other, vp, scroll, calls, page } = frozenFigma();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false }) as any;
    expect(() => figma.setCurrentPageAsync(other)).toThrow(FOCUS);
    expect(() => {
      figma.currentPage = other;
    }).toThrow(FOCUS);
    expect(() => {
      figma.viewport.center = { x: 9, y: 9 };
    }).toThrow(FOCUS);
    expect(() => {
      figma.viewport.zoom = 3;
    }).toThrow(FOCUS);
    expect(() => figma.viewport.scrollAndZoomIntoView([other])).toThrow(FOCUS);
    expect(() => {
      figma.currentPage.selection = [];
    }).toThrow(FOCUS);
    expect(calls.setCurrentPageAsync).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
    expect(vp.zoom).toBe(1);
    expect(real.currentPage).toBe(page);
  });

  it("focus calls pass through when allowed", async () => {
    const { real, other, vp, scroll } = frozenFigma();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: true }) as any;
    const p = figma.root.children[1];
    figma.viewport.zoom = 2;
    expect(vp.zoom).toBe(2);
    figma.viewport.scrollAndZoomIntoView([p]);
    expect(scroll).toHaveBeenCalledWith([other]);
    figma.currentPage = p;
    expect(real.currentPage).toBe(other);
    await figma.setCurrentPageAsync(p);
  });

  it("read-only blocks figma.createFrame and node writes; reads work", async () => {
    const { real, rect, page, calls, mixed } = frozenFigma();
    const { figma } = createSandbox(real, { readOnly: true, allowFocus: false }) as any;
    expect(() => figma.createFrame()).toThrow(RO);
    expect(calls.createFrame).not.toHaveBeenCalled();
    expect(() => figma.clientStorage.setAsync("k", 1)).toThrow(RO);
    const node = figma.currentPage.children[0];
    expect(() => {
      node.name = "x";
    }).toThrow(RO);
    expect(() => node.setPluginData("k", "v")).toThrow(RO);
    expect(() => node.remove()).toThrow(RO);
    expect(stateOf(rect).name).toBe("RECTANGLE");
    // reads
    expect(node.id).toBe(rect.id);
    expect(node.type).toBe("RECTANGLE");
    expect(node.name).toBe("RECTANGLE");
    expect(node.parent).toBe(figma.currentPage);
    expect(figma.currentPage.findAll((x: any) => x.type === "RECTANGLE")[0]).toBe(node);
    expect((await figma.getNodeByIdAsync(rect.id)).id).toBe(rect.id);
    await figma.currentPage.loadAsync();
    expect(stateOf(page).loaded).toBe(true);
    await figma.loadFontAsync({ family: "Inter", style: "Regular" });
    expect(figma.mixed).toBe(mixed);
    expect(await figma.variables.getLocalVariablesAsync()).toEqual([]);
  });

  it("keeps `in`, Object.keys and spread working on the figma proxy", () => {
    const { real } = frozenFigma();
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false }) as any;
    expect("createFrame" in figma).toBe(true);
    expect("viewport" in figma).toBe(true);
    expect("nope" in figma).toBe(false);
    expect(Object.keys(figma)).toEqual(Object.keys(real));
    expect("zoom" in figma.viewport).toBe(true);
    const spread = { ...figma.viewport };
    expect(Object.keys(spread)).toEqual(["center", "zoom", "scrollAndZoomIntoView"]);
    expect("name" in figma.currentPage).toBe(true);
  });

  it("writes on frozen nodes go through, and errors from the real setter surface", () => {
    const { real, rect } = frozenFigma();
    const recorder = { before: vi.fn(), created: vi.fn(), removed: vi.fn() };
    const { figma } = createSandbox(real, { readOnly: false, allowFocus: false, recorder }) as any;
    const node = figma.currentPage.children[0];
    node.x = 5;
    expect(stateOf(rect).x).toBe(5);
    expect(recorder.before).toHaveBeenCalledWith(rect, "x");
    expect(() => {
      node.type = "FRAME";
    }).toThrow("type is read-only");
    expect(() => {
      node.id = "nope";
    }).toThrow(TypeError);
    const f = figma.createFrame();
    expect(recorder.created).toHaveBeenCalledWith(f.id, expect.objectContaining({ id: f.id }));
  });

  it("prelude helpers run on the frozen shape", async () => {
    const { PRELUDE_SOURCE } = await import("../../../../mcp-server/src/prelude/source");
    const { real, page } = frozenFigma();
    const sandbox = createSandbox(real, { readOnly: false, allowFocus: false });
    const run = (0, eval)(
      `(async function(figma) {\n${PRELUDE_SOURCE}const t = await PluginOS.createStyledText({ family: "Inter", size: 12, characters: "Hi" });\nPluginOS.tileTopLevel(figma.currentPage)(t);\nreturn t;\n})`
    );
    const t: any = sandbox.unwrap(await run(sandbox.figma));
    expect(stateOf(t).characters).toBe("Hi");
    expect(stateOf(page).children).toContain(t);
  });
});
