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
  /** `node` is the created object when the sandbox has it (styles and pages included). */
  created(id: string, node?: BaseNode): void;
  removed(node: BaseNode): void;
  /**
   * Called right before a node's remove(), while its props are still readable
   * (real Figma only allows reading `id` afterwards). removed() follows only if
   * the remove succeeded.
   */
  beforeRemove?(node: BaseNode): void;
  /**
   * A write the journal cannot record (execute_figma): a property outside
   * JOURNALED_PROPS (`what` = prop name) or a write method without a known
   * effect on journaled props (`what` = "<method>()"). Called after the write.
   * `args` are the call's real (unwrapped) arguments, so a recorder can tell
   * which nodes a tree move involved.
   */
  untracked?(node: BaseNode, what: string, args?: unknown[]): void;
  /** A page finished loadAsync() (execute_figma listens to its nodechange). */
  pageLoaded?(page: PageNode): void;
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
 * intersect, exclude, combine*, commit*, delete*, add*, edit*, rename*, e.g.
 * addComponentProperty, editDevResourceAsync, addMode, renameMode) plus the explicit names in
 * WRITE_METHODS. Reads (get*, find*, load*, export*, loadFontAsync) pass.
 */
const WRITE_METHOD_RE =
  /^(create|remove|append|insert|set|import|group|flatten|union|subtract|intersect|exclude|combine|commit|delete|add|edit|rename)/;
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
  setEffectStyleIdAsync: ["effects", "effectStyleId"],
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

/**
 * Non-node API objects that hold document state: Variable (`resolvedType`) and
 * VariableCollection (`variableIds`). Wrapped so read-only covers them, under
 * their own kind so the recorder (node-only) never sees them.
 */
function isApiObject(v: unknown): boolean {
  if (v === null || typeof v !== "object") return false;
  const o = v as { id?: unknown; resolvedType?: unknown; variableIds?: unknown };
  return (
    typeof o.id === "string" && (typeof o.resolvedType === "string" || Array.isArray(o.variableIds))
  );
}

function isThenable(v: unknown): v is Promise<unknown> {
  return (
    v !== null &&
    typeof v === "object" &&
    typeof (v as { then?: unknown }).then === "function" &&
    !isNodeLike(v) &&
    !isApiObject(v)
  );
}

type AnyObj = Record<string | symbol, any>;
type Fn = (...args: any[]) => any;
type Kind = "root" | "node" | "object" | "viewport" | "namespace";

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
    if (isNodeLike(v)) return nodeProxy(v, nodeHandler);
    if (isApiObject(v)) return nodeProxy(v, objectHandler);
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
        if (isNodeLike(r)) recorder.created(r.id, r);
        return r;
      });
    }
    if (isNodeLike(result)) recorder.created(result.id, result);
    return result;
  }

  function notePageLoaded(page: object, result: unknown): unknown {
    if (!recorder || !recorder.pageLoaded || (page as { type?: unknown }).type !== "PAGE") {
      return result;
    }
    const done = () => recorder.pageLoaded!(page as PageNode);
    if (isThenable(result)) {
      return result.then((r) => {
        done();
        return r;
      });
    }
    done();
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
        const touched = METHOD_TOUCHES[name];
        if (touched) for (const p of touched) recordBefore(target, p);
        if (name === "remove" && recorder.beforeRemove) recorder.beforeRemove(target as BaseNode);
      }
      const realArgs = args.map(unwrapArg);
      let result = fn.apply(target, realArgs);
      // Only after the real remove() succeeded: a throwing remove records nothing.
      if (kind === "node" && recorder && name === "remove") recorder.removed(target as BaseNode);
      if (CREATOR_RE.test(name)) result = noteCreated(result);
      else if (
        (kind === "node" || kind === "object") &&
        recorder &&
        recorder.untracked &&
        name !== "remove" &&
        !METHOD_TOUCHES[name] &&
        isWriteMethod(name)
      ) {
        recorder.untracked(target as BaseNode, `${name}()`, realArgs);
      }
      if (kind === "node" && name === "loadAsync") result = notePageLoaded(target, result);
      return wrap(result);
    };
  }

  /**
   * `figma`, its namespaces and API objects are frozen on real Figma, with
   * methods/viewport/ui as non-configurable non-writable own data props. A Proxy
   * whose target is such an object must return those props unchanged (Proxy
   * invariant), which would switch the guards off. So those proxies get a fresh
   * extensible "shell" target and forward everything to the real object.
   * Node proxies keep the real node as target: only `id` is own there.
   */
  const shellToReal = new WeakMap<object, AnyObj>();
  const realOf = (target: AnyObj): AnyObj => shellToReal.get(target) ?? target;

  function makeHandler(kind: Kind): ProxyHandler<AnyObj> {
    return {
      get(target, prop) {
        const r = realOf(target);
        const value = Reflect.get(r, prop, r);
        if (typeof prop !== "string") return value;
        if (r === target) {
          // Node targets only: Proxy invariant for own non-configurable,
          // non-writable data props (just `id` on real nodes).
          const desc = Object.getOwnPropertyDescriptor(target, prop);
          if (desc && !desc.configurable && "value" in desc && !desc.writable) return value;
        }
        if (typeof value === "function") return wrapMethod(kind, r, prop, value);
        if (kind === "root" && value !== null && typeof value === "object") {
          if (prop === "viewport") return nsProxy(value, "viewport");
          if (
            !isNodeLike(value) &&
            !isApiObject(value) &&
            !Array.isArray(value) &&
            !isThenable(value)
          ) {
            return nsProxy(value, "namespace");
          }
        }
        return wrap(value);
      },
      set(target, prop, value) {
        const r = realOf(target);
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
          recordBefore(r, name);
        } else if (kind === "object") {
          if (readOnly) throw readOnlyError(`setting ${name}`);
        }
        // Setter exceptions propagate; a refused assignment (frozen/non-writable)
        // throws instead of being reported as success.
        if (!Reflect.set(r, prop, unwrapOne(value), r)) {
          throw new TypeError(`Cannot assign to read only property '${name}'`);
        }
        if (
          recorder &&
          recorder.untracked &&
          typeof prop === "string" &&
          ((kind === "node" && !JOURNALED.has(name) && name !== "selection") || kind === "object")
        ) {
          recorder.untracked(r as BaseNode, name);
        }
        return true;
      },
      has(target, prop) {
        return Reflect.has(realOf(target), prop);
      },
      ownKeys(target) {
        return Reflect.ownKeys(realOf(target));
      },
      getOwnPropertyDescriptor(target, prop) {
        const r = realOf(target);
        const desc = Reflect.getOwnPropertyDescriptor(r, prop);
        if (!desc || r === target) return desc;
        // A shell may not report non-configurable props it does not have.
        return { ...desc, configurable: true };
      },
    };
  }

  const nodeHandler = makeHandler("node");
  const objectHandler = makeHandler("object");
  const viewportHandler = makeHandler("viewport");
  const nsHandler = makeHandler("namespace");

  function shellProxy(real: object, handler: ProxyHandler<AnyObj>): object {
    const shell: AnyObj = {};
    shellToReal.set(shell, real as AnyObj);
    const p = new Proxy(shell, handler);
    proxyToTarget.set(p, real);
    return p;
  }

  function nodeProxy(node: object, handler: ProxyHandler<AnyObj>): object {
    let p = nodeProxies.get(node);
    if (!p) {
      p = handler === nodeHandler ? new Proxy(node as AnyObj, handler) : shellProxy(node, handler);
      nodeProxies.set(node, p);
      proxyToTarget.set(p, node);
    }
    return p;
  }

  function nsProxy(obj: object, kind: "viewport" | "namespace"): object {
    let p = nsProxies.get(obj);
    if (!p) {
      p = shellProxy(obj, kind === "viewport" ? viewportHandler : nsHandler);
      nsProxies.set(obj, p);
    }
    return p;
  }

  const figmaProxy = shellProxy(real, makeHandler("root"));

  return {
    figma: figmaProxy as unknown as PluginAPI,
    unwrap<T>(v: T): T {
      return unwrapOne(v) as T;
    },
  };
}
