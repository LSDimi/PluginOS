import {
  EDITORS_FEATURE,
  PROGRESS_FEATURE,
  SAFE_WRITES_FEATURE,
  type EditorType,
  type StatusMessage,
} from "@pluginos/shared";
import { resolveFileId, restampFileId } from "./utils/file-identity";

/**
 * File status and presence for the shared daemon (code.ts side).
 *
 * Kept out of code.ts (which calls figma.showUI on import) so it can be
 * unit-tested with a mock figma.
 */

// Selection changes are frequent; re-send status at most this often for them.
export const ACTIVITY_STATUS_MIN_INTERVAL_MS = 2000;

export interface StatusDeps {
  /** figma.ui.postMessage */
  post(msg: unknown): void;
  /** Whether a REST token is configured (async: figma.clientStorage). */
  restConfigured(): Promise<boolean>;
  now?(): number;
}

export interface StatusReporter {
  buildStatus(restConfigured: boolean): StatusMessage;
  sendStatus(): Promise<void>;
  setVisibility(v: "visible" | "hidden"): Promise<void>;
  isHidden(): boolean;
  onSelectionChange(): Promise<void>;
  onPageChange(): Promise<void>;
  handleRestamp(): Promise<void>;
}

export function createStatusReporter(figmaApi: PluginAPI, deps: StatusDeps): StatusReporter {
  const now = deps.now ?? (() => Date.now());
  // Opening the plugin counts as user activity.
  let lastUserActivityAt = now();
  // Reported by the UI from document.visibilityState.
  let visibility: "visible" | "hidden" = "visible";
  let lastActivityStatusAt = 0;

  function buildStatus(restConfigured: boolean): StatusMessage {
    return {
      type: "status",
      fileId: resolveFileId(figmaApi),
      fileName: figmaApi.root.name,
      // Slides and Buzz have a current page too; never let status throw.
      currentPage: figmaApi.currentPage ? figmaApi.currentPage.name : "",
      editorType: figmaApi.editorType as EditorType,
      visibility,
      lastUserActivityAt,
      rest_configured: restConfigured,
      // Ruling 31: lets the daemon tell this plugin from one that ignores readOnly.
      // "progress": this build sends PROGRESS when asked and honours CANCEL.
      // "editors": list_operations and run_operation follow the file's editor.
      features: [SAFE_WRITES_FEATURE, PROGRESS_FEATURE, EDITORS_FEATURE],
    };
  }

  async function sendStatus(): Promise<void> {
    const rest = await deps.restConfigured();
    deps.post({ type: "ws-send", payload: buildStatus(rest) });
  }

  async function setVisibility(v: "visible" | "hidden"): Promise<void> {
    if (v === visibility) return;
    visibility = v;
    await sendStatus();
  }

  // Throttled by timestamp, never a timer: timers are clamped in background tabs.
  async function onSelectionChange(): Promise<void> {
    lastUserActivityAt = now();
    if (lastUserActivityAt - lastActivityStatusAt >= ACTIVITY_STATUS_MIN_INTERVAL_MS) {
      lastActivityStatusAt = lastUserActivityAt;
      await sendStatus();
    }
  }

  async function onPageChange(): Promise<void> {
    lastUserActivityAt = now();
    lastActivityStatusAt = lastUserActivityAt;
    await sendStatus();
  }

  // Duplicate id (a duplicated Figma file carries the original's stamp): take
  // a fresh id, tell the server, then register again under the new id.
  async function handleRestamp(): Promise<void> {
    const { oldId, newId } = restampFileId(figmaApi);
    if (newId === oldId) {
      // A real figma.fileKey cannot change (the same file is open twice).
      // Reply once with the unchanged id and no status: the server treats
      // that as terminal (no restamp loop) and sends one error frame, which
      // the UI shows.
      console.warn("[PluginOS] Server reported a duplicate file id that cannot be changed:", oldId);
      deps.post({ type: "ws-send", payload: { type: "restamped", oldId, newId } });
      return;
    }
    deps.post({ type: "ws-send", payload: { type: "restamped", oldId, newId } });
    await sendStatus();
  }

  return {
    buildStatus,
    sendStatus,
    setVisibility,
    isHidden: () => visibility === "hidden",
    onSelectionChange,
    onPageChange,
    handleRestamp,
  };
}
