import { getOperation, listOperations } from "./operations/index";
import {
  createOperationContextAsync,
  NO_SESSION,
  resolvePageTarget,
  withEmptyPageHint,
} from "./operations/context";
import { safeSerialize } from "./utils/serializer";
import { handleOpenExternal } from "./handlers/open-external";
import { getPat, setPat, clearPat } from "./utils/pat";
import { createStatusReporter } from "./status";
import { runExecute } from "./sandbox/execute";
import { beginEntry, runWithJournal, shouldJournal } from "./journal/journal";
import { createJournalStore } from "./journal/store";
import { addNoCheckpointNote, ensureCheckpoint } from "./journal/checkpoint";

// Show the UI (which handles WebSocket)
figma.showUI(__html__, { width: 360, height: 600, themeColors: true });

function sendTheme(): void {
  // @ts-expect-error figma.editorPreferences is not in older @figma/plugin-typings
  const theme = (figma.editorPreferences as { theme?: string } | undefined)?.theme;
  figma.ui.postMessage({ type: "THEME_CHANGE", theme: theme === "dark" ? "dark" : "light" });
}

function sendFileName(): void {
  figma.ui.postMessage({ type: "FILE_NAME", name: figma.root.name });
}

sendTheme();
sendFileName();

// File status, presence and duplicate-id restamp (see status.ts).
const status = createStatusReporter(figma, {
  post: (msg) => figma.ui.postMessage(msg),
  restConfigured: async () => (await getPat(figma)) !== null,
});

function sendFileStatus(): Promise<void> {
  return status.sendStatus();
}

// Handle messages from the UI (which come from the WebSocket)
figma.ui.onmessage = async (msg: any) => {
  if (msg.type === "__ui_list_operations") {
    figma.ui.postMessage({ type: "__ui_list_operations_result", operations: listOperations() });
    return;
  }

  if (handleOpenExternal(msg, figma)) {
    return;
  }

  if (msg.type === "SET_PAT") {
    await setPat(figma, String(msg.token ?? ""));
    figma.ui.postMessage({ type: "PAT_STATUS", configured: (await getPat(figma)) !== null });
    await sendFileStatus();
    return;
  }
  if (msg.type === "CLEAR_PAT") {
    await clearPat(figma);
    figma.ui.postMessage({ type: "PAT_STATUS", configured: false });
    await sendFileStatus();
    return;
  }
  if (msg.type === "GET_PAT_STATUS") {
    figma.ui.postMessage({ type: "PAT_STATUS", configured: (await getPat(figma)) !== null });
    return;
  }

  if (msg.type === "ws-connected") {
    // The startup sendFileName landed in the bootloader iframe, which
    // document.write()s itself away when it swaps in the real UI — resend
    // so the post-swap UI has it. Deliberately NOT resending the theme:
    // editorPreferences.theme reports "system" when the user follows the
    // OS theme, which sendTheme coerces to "light" and would clobber the
    // UI's own (correct) matchMedia detection from bootstrap.
    sendFileName();
    void sendFileStatus();
    return;
  }

  if (msg.type === "ws-disconnected") {
    return;
  }

  if (msg.type === "visibility") {
    await status.setVisibility(msg.visibility === "hidden" ? "hidden" : "visible");
    return;
  }

  if (msg.type === "ws-message") {
    const data = msg.payload;
    if (data && data.type === "restamp") {
      await status.handleRestamp();
      return;
    }
    await handleServerMessage(data);
  }
};

const BACKGROUND_SELECTION_NOTE =
  'This file is in a background tab; the selection may be stale. Prefer node_ids or scope: "page".';

async function handleServerMessage(msg: any): Promise<void> {
  const { id, type } = msg;

  try {
    if (type === "run_operation") {
      const { operation, params } = msg;

      // Special internal operation: list all operations
      if (operation === "__list_operations") {
        const manifests = listOperations(params?.category || undefined);
        sendResult(id, true, manifests);
        return;
      }

      const handler = getOperation(operation);
      if (!handler) {
        sendResult(id, false, undefined, `Unknown operation: '${operation}'`);
        return;
      }

      const opParams = params || {};

      // Resolve an explicit page target (page_name/page_id) without moving the
      // viewport. Not-found returns a value, not a throw.
      const pageRes = await resolvePageTarget(opParams, figma);
      if (pageRes && pageRes.error) {
        sendResult(id, true, { error: pageRes.error, available_pages: pageRes.available_pages });
        return;
      }

      // Journaled write ops record before/after values through ctx.journal
      // (Ruling 2: ops with `journaled: false` and dry runs are not wrapped).
      // A journaled write first ensures the session's checkpoint (once per
      // session per file); a failed or disabled checkpoint never blocks it.
      const session = msg.session ?? NO_SESSION;
      const checkpointsOn = msg.checkpoints !== false;
      const journaled = shouldJournal(handler.manifest, opParams);
      const checkpoint = journaled
        ? await ensureCheckpoint(session, handler.manifest.name, {
            enabled: checkpointsOn,
            force: false,
          })
        : null;
      const writer = journaled ? beginEntry(session, handler.manifest.name, checkpoint) : undefined;

      const startTime = Date.now();
      const ctx = await createOperationContextAsync(
        opParams,
        handler.manifest.defaultScope ?? "page",
        {
          opName: handler.manifest.name,
          preResolvedNodes: pageRes ? pageRes.nodes : undefined,
          session: msg.session,
          journal: writer,
        }
      );
      if (ctx.guard) {
        sendResult(id, true, ctx.guard);
        return;
      }
      const run = await runWithJournal(writer, createJournalStore(figma), () =>
        handler.execute(ctx)
      );
      let result = run.result;
      const duration = Date.now() - startTime;

      // Warn-on-empty: a page-scope scan that matches 0 nodes is almost always
      // the wrong page (e.g. currentPage drifted). Surface a hint instead of a
      // silent clean pass.
      const scope =
        typeof opParams.scope === "string"
          ? opParams.scope
          : (handler.manifest.defaultScope ?? "page");
      result = withEmptyPageHint(result, {
        usedPageScope: pageRes != null || scope === "page",
        pageName: pageRes ? pageRes.pageName : undefined,
        nodeCount: ctx.nodes.length,
        missingCount: ctx.missing.length,
      });

      let out: object = { ...(safeSerialize(result) as object), _duration_ms: duration };
      if (ctx.missing.length > 0) out = { ...out, missing_node_ids: ctx.missing };
      if (run.entry) out = { ...out, journal_entry: run.entry.id };
      if (run.journalError) out = { ...out, journal_error: run.journalError };
      if (status.isHidden() && scope === "selection" && !opParams.node_ids) {
        out = { ...out, _note: BACKGROUND_SELECTION_NOTE };
      }
      if (journaled && checkpointsOn && !checkpoint) {
        out = { ...out, _note: addNoCheckpointNote((out as any)._note) };
      }
      sendResult(id, true, out);
    } else if (type === "execute") {
      const { code, timeout } = msg;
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
          });
      const out = await runExecute(
        figma,
        { run, timeout, readOnly, session: msg.session },
        { checkpoint }
      );
      // Journal fields travel beside the result, never inside it (Ruling 17).
      const meta = { ...out.meta };
      if (!readOnly && msg.checkpoints !== false && !checkpoint) {
        meta._note = addNoCheckpointNote(meta._note);
      }
      sendResult(id, true, out.value, undefined, meta);
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    sendResult(id, false, undefined, errorMessage);
  }
}

function sendResult(
  id: string,
  success: boolean,
  result?: unknown,
  error?: string,
  meta?: Record<string, string>
): void {
  const payload: Record<string, unknown> = { id, type: "result", success, result, error };
  if (meta && Object.keys(meta).length > 0) payload.meta = meta;
  figma.ui.postMessage({ type: "ws-send", payload });
}

// Catch unhandled promise rejections (safety net)
if (typeof self !== "undefined" && "addEventListener" in self) {
  (self as any).addEventListener("unhandledrejection", function (event: any) {
    console.error("[PluginOS] Unhandled rejection:", event.reason);
  });
}

// Update status when page changes (also user activity).
figma.on("currentpagechange", () => void status.onPageChange());

// Selection changes are user activity (status re-send is throttled).
figma.on("selectionchange", () => void status.onSelectionChange());

// NOTE: figma.on("documentchange", ...) requires figma.loadAllPagesAsync() first
// when the manifest uses documentAccess: "dynamic-page" (which we do). The filename
// is captured once at plugin open via sendFileName(); rename-during-session is rare
// enough that we accept the staleness rather than pay the loadAllPagesAsync cost.

// Re-send theme whenever Figma's editor theme changes (light/dark toggle).
// `themechange` is a newer event; wrap in try/catch so older clients don't crash.
try {
  // @ts-expect-error themechange is not in older @figma/plugin-typings
  figma.on("themechange", sendTheme);
} catch {
  // ignored — event unsupported in this Figma client
}
