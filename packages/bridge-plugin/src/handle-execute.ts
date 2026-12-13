// Server-message handling split out of code.ts (which calls showUI and cannot
// be imported by tests). code.ts only sends the returned envelope.
import { listOperations, listCategories } from "./operations/index";
import { currentEditor } from "./operations/registry";
import { NO_SESSION, createProgressSender } from "./operations/context";
import { CANCELLED_BEFORE_START, dispatchRunOperation, type DispatchEnv } from "./dispatch";
import { runExecute } from "./sandbox/execute";
import { CHECKPOINT_WAIT_MS, type OperationManifest } from "@pluginos/shared";
import { addNoCheckpointNote, ensureCheckpoint } from "./journal/checkpoint";

export interface ResultEnvelope {
  id: string;
  success: boolean;
  result?: unknown;
  error?: string;
  /** execute_figma: journal fields (strings) and `cancelled: true` beside the script's value. */
  meta?: Record<string, unknown>;
}

/** What a request handler needs from code.ts beyond the dispatch env. */
export interface RequestEnv extends DispatchEnv {
  /** figma.ui.postMessage, for PROGRESS frames (`ws-send`). */
  post?(msg: unknown): void;
}

// Cancel registry. Requests register synchronously when their message
// arrives; a CANCEL (handled by code.ts ahead of any other work) marks a
// running one. A CANCEL for an id not running (already answered) is dropped,
// so nothing accumulates.
const inflight = new Set<string>();
const cancelled = new Set<string>();

function track(id: unknown): { isCancelled: () => boolean; end: () => void } {
  if (typeof id !== "string") return { isCancelled: () => false, end: () => {} };
  inflight.add(id);
  return {
    isCancelled: () => cancelled.has(id),
    end: () => {
      inflight.delete(id);
      cancelled.delete(id);
    },
  };
}

/** Handles a server CANCEL; returns false for any other message. */
export function handleCancelMessage(msg: any): boolean {
  if (!msg || msg.type !== "CANCEL") return false;
  if (typeof msg.id === "string" && inflight.has(msg.id)) cancelled.add(msg.id);
  return true;
}

const PAGE_NOT_LOADED_RE = /has not been explicitly loaded|loadAsync\(\)/;
const PAGE_NOT_LOADED_TEXT =
  "PLUGINOS_PAGE_NOT_LOADED: that page isn't loaded yet. Call 'await page.loadAsync()' first, or use 'await PluginOS.pageByName(name)' / 'await PluginOS.allPages()'.";

/** Figma's raw "page not loaded" errors become one actionable code; the original first line is kept. */
function rewritePageError(message: string): string {
  if (!PAGE_NOT_LOADED_RE.test(message) || message.startsWith("PLUGINOS_")) return message;
  const original = message.split("\n")[0].slice(0, 200);
  return `${PAGE_NOT_LOADED_TEXT} (original: ${original})`;
}

/** The `execute` message: sandboxed, focus-guarded, journaled, checkpointed. */
export async function handleExecuteMessage(
  msg: any,
  figma: any,
  env: Pick<RequestEnv, "post"> = {}
): Promise<ResultEnvelope> {
  const { id, code, timeout } = msg;
  const req = track(id);
  try {
    // Agent code sees the sandbox proxy under the name `figma`: focus calls
    // throw PLUGINOS_FOCUS_GUARD, readOnly calls cannot write, and write
    // calls are journaled best-effort (sandbox/execute.ts). A checkpoint is
    // taken first, except for readOnly calls.
    // PluginOS.progress (prelude) calls `__pluginosProgress`, bound per
    // script as a parameter (never a global, so overlapping scripts cannot
    // cross-route): the same throttled sender as ctx.progress, silent unless
    // the request carried progress: true.
    const wrappedCode = `(async function(figma, __pluginosProgress) {\n${code}\n})`;
    const compiled = eval(wrappedCode) as (
      f: PluginAPI,
      progress: (done: number, total?: number, message?: string) => void
    ) => Promise<unknown>;
    const progress = createProgressSender(id, msg.progress === true, env.post);
    const run = (f: PluginAPI): Promise<unknown> => compiled(f, progress);
    const readOnly = msg.readOnly === true;
    const checkpoint = readOnly
      ? null
      : await ensureCheckpoint(msg.session ?? NO_SESSION, "execute_figma", {
          enabled: msg.checkpoints !== false,
          force: false,
          waitMs: CHECKPOINT_WAIT_MS,
        });
    // A CANCEL that arrived while the checkpoint was saved: the script never runs.
    if (req.isCancelled()) return { id, success: true, result: { ...CANCELLED_BEFORE_START } };
    const out = await runExecute(
      figma,
      { run, timeout, readOnly, session: msg.session },
      { checkpoint }
    );
    // Journal fields travel beside the result, never inside it (Ruling 17).
    const meta: Record<string, unknown> = { ...out.meta };
    if (!readOnly && msg.checkpoints !== false && !checkpoint) {
      meta._note = addNoCheckpointNote(out.meta._note);
    }
    // User code cannot be stopped; it finished after a CANCEL.
    if (req.isCancelled()) meta.cancelled = true;
    return { id, success: true, result: out.value, meta };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { id, success: false, error: rewritePageError(message) };
  } finally {
    req.end();
  }
}

/** An op for list_operations "all": name, category, description and param types. */
export function compactManifest(m: OperationManifest): {
  name: string;
  category: string;
  description: string;
  params: Record<string, string>;
} {
  const params: Record<string, string> = {};
  for (const [key, p] of Object.entries(m.params ?? {})) {
    params[key] = `${p.type}${p.required ? "" : "?"}`;
  }
  return { name: m.name, category: m.category, description: m.description, params };
}

/** The `run_operation` message (including the internal __list_operations). */
export async function handleRunOperationMessage(
  msg: any,
  env: RequestEnv
): Promise<ResultEnvelope> {
  const { id, operation, params } = msg;
  const req = track(id);
  try {
    if (operation === "__list_operations") {
      const category: string | undefined = params?.category || undefined;
      // Only the ops that run in this file's editor (Task 6).
      const editor = currentEditor();
      const named = editor ? { editor } : {};
      if (!category) {
        return {
          id,
          success: true,
          result: {
            categories: listCategories(editor),
            total: listOperations(undefined, editor).length,
            _hint: "Call list_operations({category}) for the operations in one category.",
            ...named,
          },
        };
      }
      if (category === "all") {
        // Every op in a compact form (param types only), so the whole list
        // fits the 48 KB result cap; a category gives each param's description.
        const operations = listOperations(undefined, editor).map(compactManifest);
        return {
          id,
          success: true,
          result: {
            operations,
            total: operations.length,
            _hint:
              'Compact list: "?" marks an optional param. Call list_operations({category}) for param descriptions.',
            ...named,
          },
        };
      }
      const operations = listOperations(category, editor);
      if (operations.length === 0) {
        return {
          id,
          success: true,
          result: {
            error: "unknown_category",
            available: [...listCategories(editor).map((c) => c.name), "all"],
            ...named,
          },
        };
      }
      return { id, success: true, result: { operations, total: operations.length, ...named } };
    }
    const out = await dispatchRunOperation(msg, {
      isHidden: () => env.isHidden(),
      progress: createProgressSender(id, msg.progress === true, env.post),
      isCancelled: req.isCancelled,
    });
    return out.success
      ? { id, success: true, result: out.result }
      : { id, success: false, error: out.error };
  } catch (err) {
    return { id, success: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    req.end();
  }
}
