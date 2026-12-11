import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installMockFigma } from "./helpers/mock-figma";
import {
  handleCancelMessage,
  handleExecuteMessage,
  handleRunOperationMessage,
} from "../handle-execute";
import { registerOperation } from "../operations/registry";
import type { OperationContext } from "../operations/context";
import { createStatusReporter } from "../status";

const S = { id: "s1", label: "Claude A" };

let seq = 0;
let body: (ctx: OperationContext) => Promise<unknown> = async () => ({});
const ran = vi.fn();

registerOperation({
  manifest: {
    name: "test_progress_probe",
    description: "test only",
    category: "lint" as any,
    params: {},
    returns: "{}",
    kind: "read",
    nodeScope: false,
  },
  execute: async (ctx) => {
    ran();
    return body(ctx);
  },
});

function setup(extra: Record<string, unknown> = {}) {
  const posted: any[] = [];
  const id = `p${++seq}`;
  const env = { isHidden: () => false, post: (m: unknown) => posted.push(m) };
  const msg = {
    id,
    type: "run_operation",
    operation: "test_progress_probe",
    params: {},
    session: S,
    ...extra,
  };
  const progress = () =>
    posted
      .filter((m) => m.type === "ws-send" && m.payload?.type === "PROGRESS")
      .map((m) => m.payload);
  return { id, msg, env, posted, progress };
}

beforeEach(() => {
  installMockFigma();
  ran.mockClear();
  body = async () => ({});
});
afterEach(() => vi.useRealTimers());

describe("cancel", () => {
  it("cancel received before op start: result is { cancelled: true } and the op never ran", async () => {
    const { id, msg, env } = setup();
    const p = handleRunOperationMessage(msg, env);
    expect(handleCancelMessage({ type: "CANCEL", id })).toBe(true);
    const out = await p;
    expect(out).toEqual({ id, success: true, result: { cancelled: true } });
    expect(ran).not.toHaveBeenCalled();
  });

  it("cancel during the op: ctx.isCancelled() turns true and the result carries cancelled: true", async () => {
    const { id, msg, env } = setup();
    const seen: boolean[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    body = async (ctx) => {
      seen.push(ctx.isCancelled());
      await gate;
      seen.push(ctx.isCancelled());
      return { done: 1 };
    };
    const p = handleRunOperationMessage(msg, env);
    await vi.waitFor(() => expect(ran).toHaveBeenCalled());
    handleCancelMessage({ type: "CANCEL", id });
    release();
    const out = await p;
    expect(seen).toEqual([false, true]);
    expect(out.success).toBe(true);
    expect(out.result).toMatchObject({ done: 1, cancelled: true });
  });

  it("a CANCEL for an id that is not running is ignored and does not leak into a later request", async () => {
    handleCancelMessage({ type: "CANCEL", id: "nope" });
    const { msg, env } = setup();
    const out = await handleRunOperationMessage(msg, env);
    expect(ran).toHaveBeenCalled();
    expect((out.result as any).cancelled).toBeUndefined();
  });

  it("execute_figma: a CANCEL while the checkpoint is saved means the script never runs", async () => {
    const id = `e${++seq}`;
    const figma = (globalThis as any).figma;
    (globalThis as any).__probe = vi.fn();
    const p = handleExecuteMessage(
      {
        id,
        type: "execute",
        code: "globalThis.__probe(); return 1;",
        timeout: 2000,
        session: S,
      },
      figma
    );
    handleCancelMessage({ type: "CANCEL", id });
    const out = await p;
    expect(out).toEqual({ id, success: true, result: { cancelled: true } });
    expect((globalThis as any).__probe).not.toHaveBeenCalled();
  });

  it("execute_figma: a script that finishes after CANCEL reports meta.cancelled", async () => {
    const id = `e${++seq}`;
    const figma = (globalThis as any).figma;
    let release!: () => void;
    (globalThis as any).__gate = new Promise<void>((r) => (release = r));
    (globalThis as any).__started = vi.fn();
    const p = handleExecuteMessage(
      {
        id,
        type: "execute",
        code: "globalThis.__started(); await globalThis.__gate; return 7;",
        timeout: 2000,
        session: S,
        readOnly: true,
      },
      figma
    );
    await vi.waitFor(() => expect((globalThis as any).__started).toHaveBeenCalled());
    handleCancelMessage({ type: "CANCEL", id });
    release();
    const out = await p;
    expect(out.success).toBe(true);
    expect(out.result).toBe(7);
    expect(out.meta).toMatchObject({ cancelled: true });
  });

  it("ignores messages that are not CANCEL", () => {
    expect(handleCancelMessage({ type: "run_operation", id: "x" })).toBe(false);
  });
});

describe("ctx.progress", () => {
  it("ctx.progress throttles to one message per 500 ms (timestamps, not timers)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000);
    const { id, msg, env, progress } = setup({ progress: true });
    body = async (ctx) => {
      ctx.progress(1, 10, "first");
      vi.setSystemTime(10_100);
      ctx.progress(2, 10);
      vi.setSystemTime(10_499);
      ctx.progress(3, 10);
      vi.setSystemTime(10_500);
      ctx.progress(4, 10, "fourth");
      vi.setSystemTime(10_700);
      ctx.progress(5);
      vi.setSystemTime(11_000);
      ctx.progress(6);
      return {};
    };
    await handleRunOperationMessage(msg, env);
    expect(progress()).toEqual([
      { type: "PROGRESS", id, done: 1, total: 10, message: "first" },
      { type: "PROGRESS", id, done: 4, total: 10, message: "fourth" },
      { type: "PROGRESS", id, done: 6 },
    ]);
  });

  it("ctx.progress is silent without progress: true", async () => {
    const { msg, env, posted } = setup();
    body = async (ctx) => {
      ctx.progress(1, 2, "x");
      return {};
    };
    await handleRunOperationMessage(msg, env);
    expect(posted).toEqual([]);
  });
});

describe("execute_figma __pluginosProgress", () => {
  function exec(extra: Record<string, unknown>, code: string) {
    const posted: any[] = [];
    const id = `x${++seq}`;
    const figma = (globalThis as any).figma;
    const p = handleExecuteMessage(
      { id, type: "execute", code, timeout: 2000, session: S, readOnly: true, ...extra },
      figma,
      { post: (m: unknown) => posted.push(m) }
    );
    const progress = () =>
      posted
        .filter((m) => m.type === "ws-send" && m.payload?.type === "PROGRESS")
        .map((m) => m.payload);
    return { id, p, progress };
  }

  it("sends PROGRESS through the ops' throttled sender when the request asked for it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(20_000);
    const { id, p, progress } = exec(
      { progress: true },
      "__pluginosProgress(1, 4, 'a'); __pluginosProgress(2, 4); return 1;"
    );
    const out = await p;
    expect(out.success).toBe(true);
    // The second call lands inside the 500 ms throttle window.
    expect(progress()).toEqual([{ type: "PROGRESS", id, done: 1, total: 4, message: "a" }]);
  });

  it("is silent without progress: true", async () => {
    const { p, progress } = exec({}, "__pluginosProgress(1, 4); return 1;");
    expect((await p).success).toBe(true);
    expect(progress()).toEqual([]);
  });

  it("overlapping scripts: each one's progress reaches only its own request id", async () => {
    const figma = (globalThis as any).figma;
    const posted: any[] = [];
    const post = (m: unknown) => posted.push(m);
    const g = globalThis as any;
    let releaseA!: () => void;
    let releaseB!: () => void;
    g.__gateA = new Promise<void>((r) => (releaseA = r));
    g.__gateB = new Promise<void>((r) => (releaseB = r));
    g.__startedA = vi.fn();
    g.__startedB = vi.fn();
    const idA = `ov${++seq}`;
    const idB = `ov${++seq}`;
    // A: a write (checkpoint await first). B: readOnly, starts while A runs
    // and ends after it: lifetimes overlap without nesting.
    const pA = handleExecuteMessage(
      {
        id: idA,
        type: "execute",
        code: "globalThis.__startedA(); await globalThis.__gateA; __pluginosProgress(1, 2, 'from A'); return 'A';",
        timeout: 2000,
        session: S,
        progress: true,
      },
      figma,
      { post }
    );
    await vi.waitFor(() => expect(g.__startedA).toHaveBeenCalled());
    const pB = handleExecuteMessage(
      {
        id: idB,
        type: "execute",
        code: "globalThis.__startedB(); await globalThis.__gateB; __pluginosProgress(5, 9, 'from B'); return 'B';",
        timeout: 2000,
        session: S,
        readOnly: true,
        progress: true,
      },
      figma,
      { post }
    );
    await vi.waitFor(() => expect(g.__startedB).toHaveBeenCalled());
    releaseA();
    expect((await pA).result).toBe("A");
    releaseB();
    const outB = await pB;
    expect(outB.success, outB.error).toBe(true);
    expect(outB.result).toBe("B");
    const frames = posted
      .filter((m) => m.type === "ws-send" && m.payload?.type === "PROGRESS")
      .map((m) => m.payload);
    expect(frames).toEqual([
      { type: "PROGRESS", id: idA, done: 1, total: 2, message: "from A" },
      { type: "PROGRESS", id: idB, done: 5, total: 9, message: "from B" },
    ]);
    expect("__pluginosProgress" in globalThis).toBe(false);
  });

  it("is removed after the script ends", async () => {
    const { p } = exec({ progress: true }, "return typeof __pluginosProgress;");
    expect((await p).result).toBe("function");
    expect("__pluginosProgress" in globalThis).toBe(false);
  });
});

describe("status features", () => {
  it('includes "progress"', () => {
    const figma = (globalThis as any).figma;
    const reporter = createStatusReporter(figma, {
      post: () => {},
      restConfigured: async () => false,
    });
    expect(reporter.buildStatus(false).features).toContain("progress");
  });
});
