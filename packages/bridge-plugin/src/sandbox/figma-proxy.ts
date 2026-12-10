// Sandbox for execute_figma: the agent's code sees a Proxy of `figma` instead of
// the real API. It enforces two things:
//   - Focus guard: agent code must never move the designer's page, selection or
//     viewport (PLUGINOS_FOCUS_GUARD) unless `allowFocus` is set (reveal only).
//   - Read-only mode: no document writes at all (PLUGINOS_READ_ONLY).
// It also reports writes to an optional Recorder (journal, Task 5).
//
// Wrapping model: every value with a string `id` and `type` read through the
// proxy comes back as a cached node proxy; arrays of nodes are mapped; promises
// resolve to wrapped values; callbacks passed into the API see wrapped nodes.
// Arguments are unwrapped before they reach the real API. Everything else
// (figma.mixed, paints, numbers, ...) passes through untouched.
//
// This guards against accidental focus changes and writes, not against hostile
// code: `globalThis.figma` still reaches the real API.
import { JOURNALED_PROPS, type JournaledProp } from "@pluginos/shared";

export interface Recorder {
  before(node: BaseNode, prop: JournaledProp): void;
  created(id: string): void;
  removed(node: BaseNode): void;
}

export interface SandboxOptions {
  readOnly: boolean;
  allowFocus: boolean;
  recorder?: Recorder;
}

/**
 * Method names that write to the document and are blocked in read-only mode:
 * every name matching WRITE_METHOD_RE (create*, remove*, append*, insert*, set*
 * incl. setPluginData / set*Async, import*, group, flatten, union, subtract,
 * intersect, exclude, combine*, commit*, delete*) plus the explicit names in
 * WRITE_METHODS. Reads (get*, find*, load*, export*, loadFontAsync) pass.
 */
const WRITE_METHOD_RE =
  /^(create|remove|append|insert|set|import|group|flatten|union|subtract|intersect|exclude|combine|commit|delete)/;
const WRITE_METHODS = new Set([
  "remove",
  "resize",
  "resizeWithoutConstraints",
  "rescale",
  "clone",
  "detachInstance",
  "swapComponent",
  "resetOverrides",
  "ungroup",
  "outlineStroke",
  "saveVersionHistoryAsync",
  "triggerUndo",
]);

/** Methods whose result is a node newly added to the document. */
const CREATOR_RE =
  /^(create|clone$|group$|flatten$|union$|subtract$|intersect$|exclude$|combineAsVariants$|detachInstance$|outlineStroke$)/;

/** Methods that change journaled props without an assignment. */
const METHOD_TOUCHES: Record<string, JournaledProp[]> = {
  resize: ["width", "height"],
  resizeWithoutConstraints: ["width", "height"],
  rescale: ["width", "height"],
  setBoundVariable: ["boundVariables"],
  setProperties: ["componentProperties"],
  setFillStyleIdAsync: ["fills"],
  setStrokeStyleIdAsync: ["strokes"],
  setEffectStyleIdAsync: ["effects"],
  insertCharacters: ["characters"],
  deleteCharacters: ["characters"],
};

const JOURNALED = new Set<string>(JOURNALED_PROPS);

const FOCUS_HINT =
  "use page.loadAsync() to reach other pages; only the reveal op may change page, selection or viewport.";

function focusError(what: string): Error {
  return new Error(`PLUGINOS_FOCUS_GUARD: ${what} moves the user's view; ${FOCUS_HINT}`);
}

function readOnlyError(what: string): Error {
  return new Error(
    `PLUGINOS_READ_ONLY: ${what} writes to the document, but this execute_figma call is readOnly.`
  );
}

function isWriteMethod(name: string): boolean {
  return WRITE_METHOD_RE.test(name) || WRITE_METHODS.has(name);
}

function isNodeLike(v: unknown): v is BaseNode {
  if (v === null || typeof v !== "object") return false;
  const o = v as { id?: unknown; type?: unknown };
  return typeof o.id === "string" && typeof o.type === "string";
}

function isThenable(v: unknown): v is Promise<unknown> {
  return (
    v !== null &&
    typeof v === "object" &&
    typeof (v as { then?: unknown }).then === "function" &&
    !isNodeLike(v)
  );
}

type AnyObj = Record<string | symbol, any>;
type Fn = (...args: any[]) => any;
type Kind = "root" | "node" | "viewport" | "namespace";

export function createSandbox(
  real: PluginAPI,
  opts: SandboxOptions
): { figma: PluginAPI; unwrap<T>(v: T): T } {
  const { readOnly, allowFocus, recorder } = opts;
  const proxyToTarget = new WeakMap<object, object>();
  const nodeProxies = new WeakMap<object, object>();
  const nsProxies = new WeakMap<object, object>();
  const callbackWrappers = new WeakMap<Fn, Fn>();
  const recorded = new WeakMap<object, Set<string>>();

  function unwrapOne(v: unknown): unknown {
    if (v !== null && (typeof v === "object" || typeof v === "function")) {
      const t = proxyToTarget.get(v as object);
      if (t) return t;
      if (Array.isArray(v)) {
        let changed = false;
        const out = v.map((x) => {
          const u = unwrapOne(x);
          if (u !== x) changed = true;
          return u;
        });
        return changed ? out : v;
      }
    }
    return v;
  }

  function wrap(v: unknown): unknown {
    if (v === null || typeof v !== "object") return v;
    if (proxyToTarget.has(v)) return v;
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((x) => {
        const w = wrap(x);
        if (w !== x) changed = true;
        return w;
      });
      return changed ? out : v;
    }
    if (isNodeLike(v)) return nodeProxy(v);
    if (isThenable(v)) return v.then(wrap);
    return v;
  }

  /** Callbacks passed into the API (findAll predicates, ...) see wrapped nodes. */
  function wrapCallback(fn: Fn): Fn {
    let w = callbackWrappers.get(fn);
    if (!w) {
      w = function (this: unknown, ...args: unknown[]) {
        return unwrapOne(fn.apply(this, args.map(wrap)));
      };
      callbackWrappers.set(fn, w);
    }
    return w;
  }

  function unwrapArg(v: unknown): unknown {
    if (typeof v === "function" && !proxyToTarget.has(v)) return wrapCallback(v as Fn);
    return unwrapOne(v);
  }

  function recordBefore(node: object, prop: string): void {
    if (!recorder || !JOURNALED.has(prop)) return;
    let set = recorded.get(node);
    if (!set) {
      set = new Set();
      recorded.set(node, set);
    }
    if (set.has(prop)) return;
    set.add(prop);
    recorder.before(node as BaseNode, prop as JournaledProp);
  }

  function noteCreated(result: unknown): unknown {
    if (!recorder) return result;
    if (isThenable(result)) {
      return result.then((r) => {
        if (isNodeLike(r)) recorder.created(r.id);
        return r;
      });
    }
    if (isNodeLike(result)) recorder.created(result.id);
    return result;
  }

  function guardMethod(kind: Kind, name: string): void {
    const focus =
      (kind === "root" && name === "setCurrentPageAsync") ||
      (kind === "viewport" && name === "scrollAndZoomIntoView");
    if (focus) {
      if (!allowFocus) {
        throw focusError(kind === "root" ? `figma.${name}` : `figma.viewport.${name}`);
      }
      return;
    }
    if (readOnly && isWriteMethod(name)) throw readOnlyError(`${name}()`);
  }

  function wrapMethod(kind: Kind, target: object, name: string, fn: Fn): Fn {
    return function (...args: unknown[]) {
      guardMethod(kind, name);
      if (kind === "node" && recorder) {
        if (name === "remove") recorder.removed(target as BaseNode);
        const touched = METHOD_TOUCHES[name];
        if (touched) for (const p of touched) recordBefore(target, p);
      }
      let result = fn.apply(target, args.map(unwrapArg));
      if (CREATOR_RE.test(name)) result = noteCreated(result);
      return wrap(result);
    };
  }

  function makeHandler(kind: Kind): ProxyHandler<AnyObj> {
    return {
      get(target, prop) {
        const value = target[prop];
        if (typeof prop !== "string") return value;
        if (typeof value === "function") return wrapMethod(kind, target, prop, value);
        if (kind === "root" && value !== null && typeof value === "object") {
          if (prop === "viewport") return nsProxy(value, "viewport");
          if (!isNodeLike(value) && !Array.isArray(value) && !isThenable(value)) {
            return nsProxy(value, "namespace");
          }
        }
        return wrap(value);
      },
      set(target, prop, value) {
        const name = String(prop);
        const focus =
          (kind === "root" && name === "currentPage") ||
          (kind === "viewport" && (name === "center" || name === "zoom")) ||
          (kind === "node" && name === "selection");
        if (focus) {
          if (!allowFocus) {
            const where =
              kind === "root"
                ? "figma.currentPage ="
                : kind === "viewport"
                  ? `figma.viewport.${name} =`
                  : "page.selection =";
            throw focusError(where);
          }
        } else if (kind === "node") {
          if (readOnly) throw readOnlyError(`setting node.${name}`);
          recordBefore(target, name);
        }
        target[prop] = unwrapOne(value);
        return true;
      },
    };
  }

  const nodeHandler = makeHandler("node");
  const viewportHandler = makeHandler("viewport");
  const nsHandler = makeHandler("namespace");

  function nodeProxy(node: object): object {
    let p = nodeProxies.get(node);
    if (!p) {
      p = new Proxy(node as AnyObj, nodeHandler);
      nodeProxies.set(node, p);
      proxyToTarget.set(p, node);
    }
    return p;
  }

  function nsProxy(obj: object, kind: "viewport" | "namespace"): object {
    let p = nsProxies.get(obj);
    if (!p) {
      p = new Proxy(obj as AnyObj, kind === "viewport" ? viewportHandler : nsHandler);
      nsProxies.set(obj, p);
      proxyToTarget.set(p, obj);
    }
    return p;
  }

  const figmaProxy = new Proxy(real as unknown as AnyObj, makeHandler("root"));
  proxyToTarget.set(figmaProxy, real);

  return {
    figma: figmaProxy as unknown as PluginAPI,
    unwrap<T>(v: T): T {
      return unwrapOne(v) as T;
    },
  };
}
