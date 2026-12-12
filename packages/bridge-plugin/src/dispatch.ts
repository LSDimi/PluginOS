// run_operation dispatch for built-in ops (split out of code.ts so it can be
// tested against the mock figma).
//
// Write ops that define plan() go through the plan gate (Ruling 1): the plan
// runs first, without checkpoint, journal or mutation. Above the bulk
// threshold (more than 25 nodes or more than one page) the call returns
// `{ _plan }` and changes nothing. With `params._apply = { fingerprint }` the
// op is re-planned and its fingerprint recomputed: a mismatch fails with
// PLAN_STALE and nothing is written; a match applies with a forced checkpoint.
import { CHECKPOINT_WAIT_MS, isBulkPlan, isReadOnlyOperation } from "@pluginos/shared";
import { getOperation } from "./operations/index";
import { currentEditor, opEditors, runsIn } from "./operations/registry";
import {
  createOperationContext,
  createOperationContextAsync,
  NO_SESSION,
  resolvePageTarget,
  withEmptyPageHint,
  type OperationContext,
} from "./operations/context";
import { safeSerialize } from "./utils/serializer";
import { beginEntry, runWithJournal, shouldJournal } from "./journal/journal";
import { createJournalStore } from "./journal/store";
import { addNoCheckpointNote, ensureCheckpoint } from "./journal/checkpoint";
import {
  fingerprintNodes,
  fingerprintProps,
  readApply,
  staleMessage,
  toPayload,
} from "./journal/plan";

export const BACKGROUND_SELECTION_NOTE =
  'This file is in a background tab; the selection may be stale. Prefer node_ids or scope: "page".';

export interface DispatchEnv {
  /** The file's tab is in the background (selection may be stale). */
  isHidden(): boolean;
  /** This request's ctx.progress (default: silent). */
  progress?: (done: number, total?: number, message?: string) => void;
  /** Whether the daemon sent CANCEL for this request (default: never). */
  isCancelled?: () => boolean;
}

/** The result of a request cancelled before its op started: nothing ran. */
export const CANCELLED_BEFORE_START = { cancelled: true } as const;

export type DispatchResult = { success: true; result: unknown } | { success: false; error: string };

export async function dispatchRunOperation(msg: any, env: DispatchEnv): Promise<DispatchResult> {
  const { operation, params } = msg;
  const handler = getOperation(operation);
  if (!handler) return { success: false, error: `Unknown operation: '${operation}'` };
  // Editor gate: before any Figma API call by the op, plan or apply (Task 6).
  const editor = currentEditor();
  if (!runsIn(handler.manifest, editor)) {
    const editors = opEditors(handler.manifest);
    return {
      success: true,
      result: {
        error: "unsupported_editor",
        op: operation,
        editor,
        _hint: `${operation} works in: ${editors.join(", ")}.`,
      },
    };
  }
  const figma = (globalThis as any).figma;
  const isCancelled = env.isCancelled ?? (() => false);
  const notStarted: DispatchResult = { success: true, result: { ...CANCELLED_BEFORE_START } };
  if (isCancelled()) return notStarted;

  // `_apply` is the dispatcher's, never the op's.
  const rawParams: Record<string, unknown> = params || {};
  const apply = readApply(rawParams);
  const opParams: Record<string, unknown> = {};
  for (const k of Object.keys(rawParams)) if (k !== "_apply") opParams[k] = rawParams[k];

  // Resolve an explicit page target (page_name/page_id) without moving the
  // viewport. Not-found returns a value, not a throw.
  const pageRes = await resolvePageTarget(opParams, figma);
  if (pageRes && pageRes.error) {
    return {
      success: true,
      result: { error: pageRes.error, available_pages: pageRes.available_pages },
    };
  }

  const manifest = handler.manifest;
  const defaultScope = manifest.defaultScope ?? "page";
  const session = msg.session ?? NO_SESSION;
  const checkpointsOn = msg.checkpoints !== false;
  // Journaled write ops record before/after values through ctx.journal
  // (Ruling 2: ops with `journaled: false` and dry runs are not wrapped).
  const journaled = shouldJournal(manifest, opParams);
  // A `journaled: false` write with `checkpoint: true` is gated and
  // checkpointed like a journaled one; it only skips the journal entry.
  const checkpointed =
    journaled ||
    (manifest.kind === "write" &&
      manifest.journaled === false &&
      manifest.checkpoint === true &&
      !isReadOnlyOperation(manifest.name, opParams));
  // Only a daemon that sends `session` understands `_plan` (Ruling 31): an
  // older daemon's call writes as before.
  const gated = checkpointed && typeof handler.plan === "function" && msg.session !== undefined;
  const startTime = Date.now();

  let planned: OperationContext | undefined;
  let plannedIds: string[] = [];
  if (gated) {
    planned = await createOperationContextAsync(opParams, defaultScope, {
      opName: manifest.name,
      preResolvedNodes: pageRes ? pageRes.nodes : undefined,
      session: msg.session,
    });
    if (planned.guard) return { success: true, result: planned.guard };
    const plan = await handler.plan!(planned);
    plannedIds = plan.nodeIds;
    const fp = await fingerprintNodes(figma, plan.nodeIds, fingerprintProps(manifest.touches));
    if (apply) {
      const stale = staleMessage(apply, fp);
      if (stale) return { success: false, error: stale };
    } else if (isBulkPlan(plan)) {
      return {
        success: true,
        result: { _plan: toPayload(plan, fp), _duration_ms: Date.now() - startTime },
      };
    }
  }

  // A journaled write first ensures the session's checkpoint (once per
  // session per file; every bulk apply forces a new one). A failed or
  // disabled checkpoint never blocks it, and a slow one is waited for at most
  // CHECKPOINT_WAIT_MS (Ruling 30).
  const checkpoint = checkpointed
    ? await ensureCheckpoint(session, manifest.name, {
        enabled: checkpointsOn,
        force: gated && apply !== null,
        waitMs: CHECKPOINT_WAIT_MS,
      })
    : null;
  // Saving the checkpoint can take a while: a node edited meanwhile makes the
  // plan stale too (checked again right before the write).
  if (gated && apply) {
    const fp = await fingerprintNodes(figma, plannedIds, fingerprintProps(manifest.touches));
    const stale = staleMessage(apply, fp);
    if (stale) return { success: false, error: stale };
  }
  // Last stop before the op runs: a CANCEL that arrived meanwhile wins.
  if (isCancelled()) return notStarted;
  const writer = journaled ? beginEntry(session, manifest.name, checkpoint) : undefined;
  // Only the new daemon sets `progress: true` (R10); it alone handles `_image`.
  const live = { progress: env.progress, isCancelled, imagesSupported: msg.progress === true };

  const ctx = planned
    ? // Same nodes the plan (and its fingerprint) saw; the guard already passed.
      createOperationContext(opParams, defaultScope, {
        opName: manifest.name,
        preResolvedNodes: planned.nodes,
        missing: planned.missing,
        session: msg.session,
        journal: writer,
        ...live,
      })
    : await createOperationContextAsync(opParams, defaultScope, {
        opName: manifest.name,
        preResolvedNodes: pageRes ? pageRes.nodes : undefined,
        session: msg.session,
        journal: writer,
        ...live,
      });
  if (ctx.guard) return { success: true, result: ctx.guard };
  const run = await runWithJournal(writer, createJournalStore(figma), () => handler.execute(ctx));
  let result = run.result;
  const duration = Date.now() - startTime;

  // Warn-on-empty: a page-scope scan that matches 0 nodes is almost always
  // the wrong page (e.g. currentPage drifted). Surface a hint instead of a
  // silent clean pass.
  // Ops with no node scope (Ruling 25) never read ctx.nodes: no page scan.
  const scope = typeof opParams.scope === "string" ? opParams.scope : defaultScope;
  if (manifest.nodeScope !== false) {
    result = withEmptyPageHint(result, {
      usedPageScope: pageRes != null || scope === "page",
      pageName: pageRes ? pageRes.pageName : undefined,
      nodeCount: ctx.nodes.length,
      missingCount: ctx.missing.length,
    });
  }

  let out: object = { ...(safeSerialize(result) as object), _duration_ms: duration };
  if (ctx.missing.length > 0) out = { ...out, missing_node_ids: ctx.missing };
  if (run.entry) out = { ...out, journal_entry: run.entry.id };
  // A checkpoint-only write has no journal entry for revert: name the
  // checkpoint so the agent can point the user at it.
  if (checkpointed && !journaled && checkpoint) out = { ...out, checkpoint };
  if (run.journalError) out = { ...out, journal_error: run.journalError };
  if (env.isHidden() && scope === "selection" && !opParams.node_ids) {
    out = { ...out, _note: BACKGROUND_SELECTION_NOTE };
  }
  if (checkpointed && checkpointsOn && !checkpoint) {
    out = { ...out, _note: addNoCheckpointNote((out as any)._note) };
  }
  // The op finished after a CANCEL: say so (it may have stopped early).
  if (isCancelled()) out = { ...out, cancelled: true };
  return { success: true, result: out };
}
