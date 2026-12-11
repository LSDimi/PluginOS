// Server-message handling split out of code.ts (which calls showUI and cannot
// be imported by tests). code.ts only sends the returned envelope.
import { listOperations, listCategories } from "./operations/index";
import { NO_SESSION } from "./operations/context";
import { dispatchRunOperation, type DispatchEnv } from "./dispatch";
import { runExecute } from "./sandbox/execute";
import { CHECKPOINT_WAIT_MS } from "@pluginos/shared";
import { addNoCheckpointNote, ensureCheckpoint } from "./journal/checkpoint";

export interface ResultEnvelope {
  id: string;
  success: boolean;
  result?: unknown;
  error?: string;
  meta?: Record<string, string>;
}

/** The `execute` message: sandboxed, focus-guarded, journaled, checkpointed. */
export async function handleExecuteMessage(msg: any, figma: any): Promise<ResultEnvelope> {
  const { id, code, timeout } = msg;
  try {
    // Agent code sees the sandbox proxy under the name `figma`: focus calls
    // throw PLUGINOS_FOCUS_GUARD, readOnly calls cannot write, and write
    // calls are journaled best-effort (sandbox/execute.ts). A checkpoint is
    // taken first, except for readOnly calls.
    const wrappedCode = `(async function(figma) {\n${code}\n})`;
    const run = eval(wrappedCode) as (f: PluginAPI) => Promise<unknown>;
    const readOnly = msg.readOnly === true;
    const checkpoint = readOnly
      ? null
      : await ensureCheckpoint(msg.session ?? NO_SESSION, "execute_figma", {
          enabled: msg.checkpoints !== false,
          force: false,
          waitMs: CHECKPOINT_WAIT_MS,
        });
    const out = await runExecute(
      figma,
      { run, timeout, readOnly, session: msg.session },
      { checkpoint }
    );
    // Journal fields travel beside the result, never inside it (Ruling 17).
    const meta: Record<string, string> = { ...out.meta };
    if (!readOnly && msg.checkpoints !== false && !checkpoint) {
      meta._note = addNoCheckpointNote(meta._note);
    }
    return { id, success: true, result: out.value, meta };
  } catch (err) {
    return { id, success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The `run_operation` message (including the internal __list_operations). */
export async function handleRunOperationMessage(
  msg: any,
  env: DispatchEnv
): Promise<ResultEnvelope> {
  const { id, operation, params } = msg;
  try {
    if (operation === "__list_operations") {
      const category: string | undefined = params?.category || undefined;
      if (!category) {
        return {
          id,
          success: true,
          result: {
            categories: listCategories(),
            total: listOperations().length,
            _hint: "Call list_operations({category}) for the operations in one category.",
          },
        };
      }
      if (category === "all") {
        const operations = listOperations();
        return { id, success: true, result: { operations, total: operations.length } };
      }
      const operations = listOperations(category);
      if (operations.length === 0) {
        return {
          id,
          success: true,
          result: {
            error: "unknown_category",
            available: [...listCategories().map((c) => c.name), "all"],
          },
        };
      }
      return { id, success: true, result: { operations, total: operations.length } };
    }
    const out = await dispatchRunOperation(msg, env);
    return out.success
      ? { id, success: true, result: out.result }
      : { id, success: false, error: out.error };
  } catch (err) {
    return { id, success: false, error: err instanceof Error ? err.message : String(err) };
  }
}
