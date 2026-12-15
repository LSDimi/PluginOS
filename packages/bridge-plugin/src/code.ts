import { listOperations } from "./operations/index";
import { currentEditor } from "./operations/registry";
import { hasApi } from "./operations/support";
import {
  handleCancelMessage,
  handleExecuteMessage,
  handleRunOperationMessage,
} from "./handle-execute";
import { handleOpenExternal } from "./handlers/open-external";
import { getPat, setPat, clearPat, getPatSavedAt } from "./utils/pat";

/** Tell the UI whether a comments token is set, and since when. */
async function postPatStatus(): Promise<void> {
  const configured = (await getPat(figma)) !== null;
  const savedAt = configured ? await getPatSavedAt(figma) : null;
  figma.ui.postMessage({ type: "PAT_STATUS", configured, savedAt });
}
import { createStatusReporter } from "./status";

declare const __MCP_VERSION__: string;

// This build's version. The panel UI is fetched from the server, so only
// code.js knows which release Figma actually loaded.
const CODE_VERSION = typeof __MCP_VERSION__ === "string" ? __MCP_VERSION__ : "";

// Show the UI (which handles WebSocket)
figma.showUI(__html__, { width: 360, height: 600, themeColors: true });

function sendTheme(): void {
  // Not every editor (FigJam, Slides, Buzz) exposes editor preferences.
  if (!hasApi(figma, "editorPreferences")) return;
  // @ts-expect-error figma.editorPreferences is not in older @figma/plugin-typings
  const theme = (figma.editorPreferences as { theme?: string } | undefined)?.theme;
  // Only forward an explicit choice. With undefined or "system" the UI keeps
  // the theme it detected itself (bootloader capture, html class, matchMedia).
  if (theme !== "dark" && theme !== "light") return;
  figma.ui.postMessage({ type: "THEME_CHANGE", theme });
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
  // CANCEL first, synchronously: it must mark the running request before any
  // other work (each message is its own onmessage call, so the request it
  // targets is suspended at an await, not blocking this one).
  if (msg.type === "ws-message" && handleCancelMessage(msg.payload)) return;

  if (msg.type === "__ui_list_operations") {
    figma.ui.postMessage({
      type: "__ui_list_operations_result",
      // The panel lists only the ops that run in this editor.
      operations: listOperations(undefined, currentEditor()),
    });
    return;
  }

  if (msg.type === "UI_THEME") {
    // Diagnostics only: which theme the panel picked and why.
    const { type: _type, ...report } = msg;
    void figma.clientStorage.setAsync("pos_ui_theme", { ...report, at: Date.now() });
    return;
  }

  if (handleOpenExternal(msg, figma)) {
    return;
  }

  if (msg.type === "SET_PAT") {
    await setPat(figma, String(msg.token ?? ""));
    await postPatStatus();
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
    await postPatStatus();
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
    figma.ui.postMessage({ type: "CODE_VERSION", version: CODE_VERSION });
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

async function handleServerMessage(msg: any): Promise<void> {
  let env;
  if (msg.type === "run_operation") {
    env = await handleRunOperationMessage(msg, {
      isHidden: () => status.isHidden(),
      post: (m) => figma.ui.postMessage(m),
    });
  } else if (msg.type === "execute") {
    env = await handleExecuteMessage(msg, figma, { post: (m) => figma.ui.postMessage(m) });
  } else return;
  sendResult(env.id, env.success, env.result, env.error, env.meta);
}

function sendResult(
  id: string,
  success: boolean,
  result?: unknown,
  error?: string,
  meta?: Record<string, unknown>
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

// Update status when page changes (also user activity). Guarded: an editor
// without one of these events must still open the plugin.
try {
  figma.on("currentpagechange", () => void status.onPageChange());
} catch {
  // ignored: no page-change event in this editor
}

// Selection changes are user activity (status re-send is throttled).
try {
  figma.on("selectionchange", () => void status.onSelectionChange());
} catch {
  // ignored: no selection-change event in this editor
}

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
