// Shared in-memory `figma` mock for the safe-writes (Plan 2) tests.
//
// Provides root plugin data, scene nodes with plugin data, getNodeByIdAsync,
// createFrame, a saveVersionHistoryAsync stub and figma.mixed. Nodes are plain
// mutable objects (real Figma nodes are frozen with accessors on the
// prototype; the code under test only reads/writes them through properties).

export interface MockNode {
  id: string;
  type: string;
  name: string;
  parent: MockNode | null;
  removed: boolean;
  children?: MockNode[];
  [prop: string]: any;
}

export interface MockFigma {
  figma: any;
  root: MockNode;
  page: MockNode;
  nodes: Map<string, MockNode>;
  /** Root plugin data, exposed for assertions. */
  rootData: Map<string, string>;
  addNode(type: string, props?: Record<string, unknown>): MockNode;
  /** Add another (non-current) page to the document. */
  addPage(name: string): MockNode;
  /** Every saveVersionHistoryAsync call (title, description). */
  checkpoints: Array<{ title: string; description?: string }>;
  /**
   * Deliver a NodeChangeEvent to the page's `nodechange` listeners. Like real
   * Figma the event is batched: listeners run on a later microtask.
   */
  emitNodeChange(page: MockNode, changes: Array<Record<string, unknown>>): void;
  /** Number of `nodechange` listeners registered on the page. */
  listenerCount(page: MockNode): number;
  /** Add a local Variable, reachable through figma.variables.getVariableByIdAsync. */
  addVariable(name: string): { id: string; name: string; resolvedType: string };
}

export interface MockFigmaOptions {
  saveVersionHistory?: "ok" | "reject";
  /** Delay (ms, via setTimeout) before saveVersionHistoryAsync records and resolves. */
  saveVersionHistoryDelayMs?: number;
  /**
   * Like real Figma: after remove(), reading or writing any prop of the node
   * except `id` and `removed` throws.
   */
  strictRemoved?: boolean;
}

function poisonRemoved(node: Record<string, any>): void {
  for (const key of Object.keys(node)) {
    if (key === "id" || key === "removed") continue;
    Object.defineProperty(node, key, {
      configurable: true,
      enumerable: true,
      get() {
        throw new Error(`The node with id "${node.id}" does not exist`);
      },
      set() {
        throw new Error(`The node with id "${node.id}" does not exist`);
      },
    });
  }
}

type Listener = (event: unknown) => void;

/** PageNode.on/off("nodechange") and loadAsync on a mock page. */
function pageEventMethods(page: Record<string, any>, listeners: Map<object, Set<Listener>>): void {
  const set = new Set<Listener>();
  listeners.set(page, set);
  page.on = (event: string, fn: Listener) => {
    if (event === "nodechange") set.add(fn);
  };
  page.off = (event: string, fn: Listener) => {
    if (event === "nodechange") set.delete(fn);
  };
  page.loadAsync = async () => {};
}

function pluginDataMethods(target: Record<string, any>, data: Map<string, string>): void {
  target.setPluginData = (key: string, value: string) => {
    if (value === "") data.delete(key);
    else data.set(key, String(value));
  };
  target.getPluginData = (key: string) => data.get(key) ?? "";
  target.getPluginDataKeys = () => Array.from(data.keys());
}

export function createMockFigma(opts: MockFigmaOptions = {}): MockFigma {
  let seq = 1;
  const nodes = new Map<string, MockNode>();
  const rootData = new Map<string, string>();
  const checkpoints: Array<{ title: string; description?: string }> = [];
  const mixed = Symbol("figma.mixed");
  const listeners = new Map<object, Set<Listener>>();

  const root: MockNode = {
    id: "0:0",
    type: "DOCUMENT",
    name: "Mock file",
    parent: null,
    removed: false,
    children: [],
  };
  pluginDataMethods(root, rootData);

  const page: MockNode = {
    id: "0:1",
    type: "PAGE",
    name: "Page 1",
    parent: root,
    removed: false,
    children: [],
    selection: [],
  };
  pluginDataMethods(page, new Map());
  pageEventMethods(page, listeners);
  root.children!.push(page);
  page.appendChild = (child: MockNode) => {
    if (child.parent && child.parent.children) {
      child.parent.children = child.parent.children.filter((c) => c !== child);
    }
    child.parent = page;
    page.children!.push(child);
  };
  page.findAll = () => Array.from(nodes.values()).filter((n) => !n.removed);

  const extraPages = new Map<string, MockNode>();
  function addPage(name: string): MockNode {
    const p: MockNode = {
      id: `0:${extraPages.size + 2}`,
      type: "PAGE",
      name,
      parent: root,
      removed: false,
      children: [],
    };
    pluginDataMethods(p, new Map());
    pageEventMethods(p, listeners);
    p.remove = () => {
      p.removed = true;
      root.children = root.children!.filter((c) => c !== p);
      if (opts.strictRemoved) poisonRemoved(p);
    };
    root.children!.push(p);
    extraPages.set(p.id, p);
    return p;
  }

  function addNode(type: string, props: Record<string, unknown> = {}): MockNode {
    const id = `1:${++seq}`;
    const node: MockNode = {
      id,
      type,
      name: `${type} ${seq}`,
      parent: page,
      removed: false,
      visible: true,
      opacity: 1,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      rotation: 0,
      fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1 }, opacity: 1 }],
      strokes: [],
      effects: [],
      ...props,
    };
    if (type === "TEXT" && node.characters === undefined) node.characters = "";
    if (type === "TEXT" && node.fontName === undefined) {
      node.fontName = { family: "Inter", style: "Regular" };
    }
    pluginDataMethods(node, new Map());
    node.resize = (w: number, h: number) => {
      node.width = w;
      node.height = h;
    };
    node.remove = () => {
      node.removed = true;
      if (node.parent && node.parent.children) {
        node.parent.children = node.parent.children.filter((c) => c !== node);
      }
      if (opts.strictRemoved) poisonRemoved(node);
    };
    const adopt = (child: MockNode, index?: number) => {
      if (child.parent && child.parent.children) {
        child.parent.children = child.parent.children.filter((c) => c !== child);
      }
      child.parent = node;
      node.children = node.children ?? [];
      if (index === undefined) node.children.push(child);
      else node.children.splice(index, 0, child);
    };
    node.appendChild = (child: MockNode) => adopt(child);
    node.insertChild = (index: number, child: MockNode) => adopt(child, index);
    node.clone = () => {
      const copy = addNode(node.type, {});
      for (const k of Object.keys(node)) {
        if (typeof node[k] === "function" || k === "id" || k === "parent") continue;
        copy[k] = JSON.parse(JSON.stringify(node[k] ?? null));
      }
      copy.removed = false;
      return copy;
    };
    node.getStyledTextSegments = () => [{ fontName: node.fontName }];
    nodes.set(id, node);
    page.children!.push(node);
    return node;
  }

  const variables = new Map<string, { id: string; name: string; resolvedType: string }>();
  function addVariable(name: string) {
    const v = { id: `VariableID:1:${variables.size + 1}`, name, resolvedType: "COLOR" };
    variables.set(v.id, v);
    return v;
  }

  const figma: any = {
    mixed,
    variables: {
      async getVariableByIdAsync(id: string) {
        return variables.get(id) ?? null;
      },
    },
    root,
    currentPage: page,
    async setCurrentPageAsync() {},
    async getNodeByIdAsync(id: string) {
      if (id === root.id) return root;
      if (id === page.id) return page;
      const extra = extraPages.get(id);
      if (extra) return extra.removed ? null : extra;
      const n = nodes.get(id);
      return n && !n.removed ? n : null;
    },
    createFrame() {
      return addNode("FRAME", { fills: [], layoutMode: "NONE" });
    },
    async loadFontAsync() {},
    commitUndo() {},
    async saveVersionHistoryAsync(title: string, description?: string) {
      if (opts.saveVersionHistory === "reject") throw new Error("Cannot save version (view-only)");
      if (opts.saveVersionHistoryDelayMs) {
        await new Promise((r) => setTimeout(r, opts.saveVersionHistoryDelayMs));
      }
      checkpoints.push({ title, description });
      return { id: `v${checkpoints.length}` };
    },
  };

  function emitNodeChange(target: MockNode, changes: Array<Record<string, unknown>>): void {
    const set = listeners.get(target);
    queueMicrotask(() => {
      if (!set) return;
      for (const fn of Array.from(set)) fn({ nodeChanges: changes });
    });
  }

  function listenerCount(target: MockNode): number {
    return listeners.get(target)?.size ?? 0;
  }

  return {
    figma,
    root,
    page,
    nodes,
    rootData,
    addNode,
    addPage,
    checkpoints,
    emitNodeChange,
    listenerCount,
    addVariable,
  };
}

/** Install a fresh mock as `globalThis.figma`. */
export function installMockFigma(opts?: MockFigmaOptions): MockFigma {
  const m = createMockFigma(opts);
  (globalThis as any).figma = m.figma;
  return m;
}
