import { initAgentPicker } from "./ui/agent-picker";
import {
  attachThemeListener,
  detectInitialThemeWithSource,
  applyTheme,
  restoreFigmaTheme,
} from "./ui/theme";
import { getLastPort, setLastPort } from "./ui/storage";
import { ActivityLog, type LogEntry } from "./ui/activity-log";
import { isCompatibleProtocol } from "./ui/version-check";
import { connectWithHello, readHello, type HelloInfo } from "./ui/connect";
import { upgradeCommand } from "@pluginos/shared";
import { createOpTelemetryHandler } from "./ui/op-telemetry";
import { copyText } from "./ui/clipboard";
import { discoverDaemons } from "./discovery";
import { answerPing, serverErrorText, startVisibilityReporting } from "./ui/presence";
import {
  renderUI,
  renderSessions,
  formatElapsed,
  stalestVersion,
  type AppState,
  type SessionsPayload,
} from "./ui/render-ui";
import { nextReconnectDelay, shouldShowConnecting, BACKOFF_WINDOW_MS } from "./ui/reconnect-policy";
import {
  VERSION,
  DXT_DOWNLOAD_URL,
  CLAUDE_CODE_STEP_1,
  CLAUDE_CODE_STEP_2,
  CURSOR_NPX_COMMAND,
  CURSOR_MCP_CONFIG,
  TIER_1_RULES,
  WHY_THIS_SETUP,
} from "./ui/strings";

const PORT_MIN = 9500;
const PORT_MAX = 9510;

type StatusState = "disconnected" | "connecting" | "connected" | "running" | "mismatch";

let activeSocket: WebSocket | null = null;
let isScanning = false;
let reconnectIndex = 0;
let reconnectTimer: number | null = null;
let reconnectStartedAt = 0;
let activityLog: ActivityLog;
let cachedFileName = "—";
let cachedOpsCount: number | undefined;
let cachedOpsNames: string[] | undefined;
/** code.js's build version, reported on ws-connected; absent from older code.js. */
let cachedCodeVersion: string | undefined;
let currentState: AppState = { kind: "disconnected" };
let elapsedTimer: number | null = null;
let lastSessions: SessionsPayload | null = null;
let sessionsTimer: number | null = null;

/** Draw the session rows; the footer's relative time refreshes every 30 s while shown. */
function showSessions(payload: SessionsPayload | null): void {
  lastSessions = payload;
  renderSessions(payload, cachedFileName);
  if (payload?.lastEdit && sessionsTimer === null) {
    sessionsTimer = window.setInterval(() => renderSessions(lastSessions, cachedFileName), 30_000);
  } else if (!payload?.lastEdit && sessionsTimer !== null) {
    window.clearInterval(sessionsTimer);
    sessionsTimer = null;
  }
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function setState(next: AppState): void {
  currentState = next;
  renderUI(next);
  if (activityLog) {
    activityLog.render();
  }

  if (next.kind === "connected" && next.running) {
    if (elapsedTimer === null) {
      elapsedTimer = window.setInterval(() => {
        if (currentState.kind === "connected" && currentState.running) {
          const elapsed = document.getElementById("run-elapsed");
          if (elapsed) {
            elapsed.textContent = formatElapsed(Date.now() - currentState.running.startedAt);
          }
        }
      }, 100);
    }
  } else if (elapsedTimer !== null) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function computeNextStateFromStatus(prev: AppState, status: StatusState): AppState {
  switch (status) {
    case "disconnected":
      return { kind: "disconnected" };
    case "connecting":
      return {
        kind: "connecting",
        lastKnownPort:
          prev.kind === "connected"
            ? prev.port
            : prev.kind === "connecting"
              ? prev.lastKnownPort
              : null,
      };
    case "connected":
      if (prev.kind === "connected") {
        return { ...prev, running: null };
      }
      return {
        kind: "connected",
        file: { name: "—", key: "—" },
        port: 0,
        running: null,
      };
    case "running":
      // running is set by the op-start code path that has the op info;
      // a bare setStatus("running") preserves prev state.
      return prev;
    case "mismatch":
      return {
        kind: "mismatch",
        reason: "",
        serverVersion: "—",
        pluginVersion: "—",
      };
  }
}

function setStatus(state: StatusState, _text?: string): void {
  // Adapter: maps the old 5-state model onto the new AppState union.
  // Existing call sites still work; future PR can inline at the call sites.
  const next = computeNextStateFromStatus(currentState, state);
  setState(next);
}

function showRunning(running: boolean, op?: string, params?: Record<string, unknown>): void {
  if (running) {
    if (currentState.kind === "connected") {
      setState({
        ...currentState,
        running: {
          name: op ?? "—",
          paramsPreview: formatParams(params),
          startedAt: Date.now(),
        },
      });
    }
  } else {
    if (currentState.kind === "connected") {
      setState({ ...currentState, running: null });
    }
  }
}

function formatParams(p: Record<string, unknown> | undefined): string {
  if (!p) return "—";
  const entries = Object.entries(p);
  if (entries.length === 0) return "—";
  return entries
    .map(([k, v]) => `${k}: ${typeof v === "string" ? `"${v}"` : JSON.stringify(v)}`)
    .join(" · ");
}

function wireCopyButtons(): void {
  const map: Record<string, () => string> = {
    "cc-1": () => CLAUDE_CODE_STEP_1,
    "cc-2": () => CLAUDE_CODE_STEP_2,
    "other-1": () => CURSOR_NPX_COMMAND,
    "other-2": () => CURSOR_MCP_CONFIG,
    "other-3": () => TIER_1_RULES,
    mismatch: () => $("mismatch-cmd").textContent ?? "",
  };
  document.querySelectorAll<HTMLButtonElement>("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.copy ?? "";
      const text = map[key]?.() ?? "";
      const original = btn.textContent;
      if (await copyText(text)) {
        btn.classList.add("copied");
        btn.textContent = "✓ Copied";
      } else {
        btn.textContent = "⚠ Copy failed";
      }
      window.setTimeout(() => {
        btn.classList.remove("copied");
        btn.textContent = original ?? "Copy";
      }, 1500);
    });
  });
}

function populateStaticStrings(): void {
  $("cc-cmd-1").textContent = CLAUDE_CODE_STEP_1;
  $("cc-cmd-2").textContent = CLAUDE_CODE_STEP_2;
  $("other-cmd").textContent = CURSOR_NPX_COMMAND;
  $("other-config").textContent = CURSOR_MCP_CONFIG;
  $("why-text").textContent = WHY_THIS_SETUP;
}

function wireWhyToggle(): void {
  const wrap = document.querySelector(".why") as HTMLElement;
  $("why-toggle").addEventListener("click", () => {
    const expanded = wrap.getAttribute("aria-expanded") === "true";
    wrap.setAttribute("aria-expanded", expanded ? "false" : "true");
  });
}

function wireRetryButton(): void {
  $("btn-check").addEventListener("click", () => {
    cancelReconnect();
    void scanAndConnect();
  });
}

function wireSetupToggle(): void {
  $("btn-setup").addEventListener("click", () => {
    if (currentState.kind === "connected") {
      setState({ ...currentState, setupOpen: !currentState.setupOpen });
    }
  });
}

function wireDxtButton(): void {
  // Use figma.openExternal via code.ts — clicking an <a href> would navigate
  // the plugin iframe itself and blank the UI (see handlers/open-external.ts).
  $("btn-dxt").addEventListener("click", () => {
    parent.postMessage({ pluginMessage: { type: "open-external", url: DXT_DOWNLOAD_URL } }, "*");
  });
}

const FIGMA_PAT_DOCS_URL = "https://www.figma.com/developers/api#access-tokens";

function setPatStatusText(configured: boolean): void {
  const el = document.getElementById("pat-status");
  if (el) el.textContent = configured ? "Configured ✓" : "Not configured";
}

function wirePatSection(): void {
  const input = document.getElementById("pat-input") as HTMLInputElement | null;
  const saveBtn = document.getElementById("btn-pat-save");
  const clearBtn = document.getElementById("btn-pat-clear");
  const docsLink = document.getElementById("pat-docs-link");

  saveBtn?.addEventListener("click", () => {
    const token = input?.value ?? "";
    if (!token.trim()) return;
    parent.postMessage({ pluginMessage: { type: "SET_PAT", token } }, "*");
    // Never leave the token sitting in the DOM after submit.
    if (input) input.value = "";
  });

  clearBtn?.addEventListener("click", () => {
    parent.postMessage({ pluginMessage: { type: "CLEAR_PAT" } }, "*");
    if (input) input.value = "";
  });

  docsLink?.addEventListener("click", (e) => {
    e.preventDefault();
    parent.postMessage({ pluginMessage: { type: "open-external", url: FIGMA_PAT_DOCS_URL } }, "*");
  });

  // Ask code.ts for the current configured state on init.
  parent.postMessage({ pluginMessage: { type: "GET_PAT_STATUS" } }, "*");
}

function wireMismatchCopyButtons(): void {
  function copyWithFeedback(btn: HTMLElement, sourceId: string): void {
    const text = document.getElementById(sourceId)?.textContent ?? "";
    const original = btn.textContent;
    void (async () => {
      btn.textContent = (await copyText(text)) ? "✓ Copied" : "⚠ Copy failed";
      window.setTimeout(() => {
        btn.textContent = original ?? "Copy";
      }, 1500);
    })();
  }
  document.getElementById("btn-copy-update")?.addEventListener("click", (e) => {
    copyWithFeedback(e.currentTarget as HTMLElement, "mismatch-cmd");
  });
  document.getElementById("btn-copy-path")?.addEventListener("click", (e) => {
    copyWithFeedback(e.currentTarget as HTMLElement, "mismatch-path");
  });
  document.getElementById("btn-copy-prompt")?.addEventListener("click", (e) => {
    const btn = e.currentTarget as HTMLElement;
    const text = btn.dataset.copyText ?? "";
    const original = btn.textContent;
    void (async () => {
      btn.textContent = (await copyText(text)) ? "✓ Copied" : "⚠ Copy failed";
      window.setTimeout(() => {
        btn.textContent = original ?? "Copy prompt for your AI agent";
      }, 1500);
    })();
  });
}

function recordHistory(entry: LogEntry): void {
  activityLog.push(entry);
  activityLog.render();
}

const DOCTOR_COMMAND = "npx pluginos doctor";

/** Step 1 on the update screen: the install command pinned to the server's version. */
function updateCommand(serverVersion: string): string {
  return serverVersion ? upgradeCommand(serverVersion) : DOCTOR_COMMAND;
}

function showMismatch(serverVersion: string, hello?: HelloInfo): void {
  // Only the protocol decides compatibility; doctor reports which versions
  // are running and which pin to change.
  setState({
    kind: "mismatch",
    reason: "It speaks a different PluginOS protocol.",
    serverVersion: serverVersion || "unknown",
    pluginVersion: VERSION,
    command: updateCommand(serverVersion),
    manifestPath: hello?.manifestPath,
    platform: hello?.platform,
  });
}

async function scanAndConnect(opts: { quiet?: boolean } = {}): Promise<void> {
  if (isScanning) return;
  isScanning = true;
  try {
    if (!opts.quiet) setStatus("connecting");
    const lastPort = getLastPort();
    const order: number[] = [];
    if (lastPort) order.push(lastPort);
    for (let p = PORT_MIN; p <= PORT_MAX; p++) if (p !== lastPort) order.push(p);

    // Only ports answering GET /pluginos with this plugin's protocol are
    // tried (daemon before handover, then newest). Pre-1.0 servers still
    // running on the machine are never connected to.
    const ranked = await discoverDaemons(order);
    for (const candidate of ranked) {
      const ok = await tryConnect(candidate.port);
      if (ok) {
        setLastPort(candidate.port);
        return;
      }
    }

    if (!opts.quiet) setStatus("disconnected");
    scheduleReconnect();
  } finally {
    isScanning = false;
  }
}

async function tryConnect(port: number): Promise<boolean> {
  // A socket that opens is not a working server: legacy pre-0.5.0 servers
  // accept connections but never send SERVER_HELLO. Success requires the
  // hello within the deadline, otherwise we close and try the next port.
  const result = await connectWithHello(`ws://localhost:${port}`, {
    openTimeoutMs: 1500,
    helloTimeoutMs: 2000,
  });
  if (!result) return false;
  const socket = result.socket as WebSocket;
  if (activeSocket && activeSocket !== socket) {
    try {
      activeSocket.close();
    } catch {
      /* ignore */
    }
  }
  activeSocket = socket;
  attachSocketHandlers(socket, port);
  handleHello(socket, port, result.hello);
  return true;
}

function handleHello(socket: WebSocket, port: number, hello: HelloInfo): void {
  handleOpTelemetry.reset();
  if (hello.protocol === undefined || !isCompatibleProtocol(hello.protocol)) {
    showMismatch(hello.packageVersion, hello);
    // Stop the relay before tearing down. The close handler still fires and
    // schedules a reconnect, but we push it straight into slow-poll so the
    // mismatch view isn't repeatedly stomped by fast, noisy retries.
    reconnectStartedAt = Date.now() - BACKOFF_WINDOW_MS - 1;
    reconnectIndex = Math.max(reconnectIndex, 1);
    activeSocket = null;
    socket.close();
    return;
  }
  setState({
    kind: "connected",
    file: { name: cachedFileName, key: "—" },
    port,
    running: null,
    opsCount: cachedOpsCount,
    opsNames: cachedOpsNames,
    pluginVersion: stalestVersion(VERSION, cachedCodeVersion),
    serverVersion: hello.packageVersion,
  });
  reconnectIndex = 0;
  // Tell code.ts so it can post the initial status (file name, etc.) back through us.
  parent.postMessage({ pluginMessage: { type: "ws-connected" } }, "*");
  // Ask code.ts for the registered operations so the count can be shown.
  parent.postMessage({ pluginMessage: { type: "__ui_list_operations" } }, "*");
}

const handleOpTelemetry = createOpTelemetryHandler({
  showRunning: (r, op, params) => showRunning(r, op, params),
  recordHistory: (e) => recordHistory(e),
});

function attachSocketHandlers(socket: WebSocket, port: number): void {
  socket.addEventListener("message", (e: MessageEvent) => {
    const raw = typeof e.data === "string" ? e.data : "";
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    // Heartbeat: answered here on receipt, never via code.ts (background
    // tabs clamp timers but deliver messages at once).
    if (answerPing(msg, socket)) return;
    if (msg?.type === "SERVER_HELLO") {
      // First hello is consumed by connectWithHello during tryConnect; this
      // branch handles any re-hello the server sends on an established socket.
      handleHello(socket, port, readHello(msg));
      return;
    }
    const text = serverErrorText(msg);
    if (text !== null) {
      // Protocol error from the server (e.g. a status it could not register,
      // or the same file open twice). Shown in the activity log; never
      // forwarded to code.ts.
      console.warn("[PluginOS] Server error:", text);
      recordHistory({ op: "server", status: "error", durationMs: 0, params: {}, error: text });
      return;
    }
    if (msg?.type === "SESSIONS") {
      // Local display only, never forwarded to code.ts.
      if (Array.isArray(msg.sessions)) {
        showSessions({ sessions: msg.sessions, lastEdit: msg.lastEdit ?? null });
      }
      return;
    }
    if (handleOpTelemetry(msg)) return;
    // Everything else (run_operation, execute, etc.) is forwarded to code.ts via postMessage.
    parent.postMessage({ pluginMessage: { type: "ws-message", payload: msg } }, "*");
  });

  socket.addEventListener("close", () => {
    handleOpTelemetry.reset();
    if (activeSocket === socket) activeSocket = null;
    showSessions(null);
    parent.postMessage({ pluginMessage: { type: "ws-disconnected" } }, "*");
    if (currentState.kind !== "mismatch") setStatus("connecting", "Reconnecting…");
    scheduleReconnect();
  });
}

/**
 * Listen for postMessage from code.ts and forward outbound `ws-send` payloads
 * to the live MCP-server socket. Also picks up THEME_CHANGE and FILE_NAME
 * messages (handled by theme.ts and bootstrap's own listener respectively, but
 * surfaced here for the ws-send relay).
 */
function attachOutboundRelay(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    const msg = event.data?.pluginMessage;
    if (!msg || msg.type !== "ws-send") return;
    if (activeSocket?.readyState === WebSocket.OPEN) {
      try {
        activeSocket.send(JSON.stringify(msg.payload));
      } catch {
        // ignored — socket may have closed mid-send; reconnect logic will handle it.
      }
    }
  });
}

function scheduleReconnect(): void {
  if (reconnectIndex === 0) reconnectStartedAt = Date.now();
  const decision = nextReconnectDelay(reconnectIndex, Date.now() - reconnectStartedAt);
  reconnectIndex += 1;
  const quiet = !shouldShowConnecting(currentState.kind, decision.phase);
  if (decision.phase === "slow-poll" && currentState.kind === "connecting") {
    // First transition into slow poll: settle the UI on the disconnected view
    // (with its setup instructions) instead of an eternal spinner. Mismatch
    // stays mismatch — it carries the version guidance.
    setStatus("disconnected");
  }
  reconnectTimer = window.setTimeout(() => {
    void scanAndConnect({ quiet });
  }, decision.delayMs);
}

function cancelReconnect(): void {
  if (reconnectTimer != null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectIndex = 0;
}

function attachPluginMessageListener(): void {
  window.addEventListener("message", (event: MessageEvent) => {
    const msg = event.data?.pluginMessage;
    if (!msg) return;
    if (msg.type === "FILE_NAME") {
      cachedFileName = msg.name ?? "—";
      if (lastSessions) renderSessions(lastSessions, cachedFileName);
      if (currentState.kind === "connected") {
        setState({ ...currentState, file: { ...currentState.file, name: cachedFileName } });
      }
    }
    if (msg.type === "CODE_VERSION") {
      cachedCodeVersion = typeof msg.version === "string" ? msg.version : undefined;
      if (currentState.kind === "connected") {
        setState({ ...currentState, pluginVersion: stalestVersion(VERSION, cachedCodeVersion) });
      }
    }
    if (msg.type === "PAT_STATUS") {
      setPatStatusText(Boolean(msg.configured));
    }
    if (msg.type === "__ui_list_operations_result") {
      const ops = Array.isArray(msg.operations) ? msg.operations : undefined;
      cachedOpsCount = ops?.length;
      cachedOpsNames = ops
        ?.map((op: { name?: string }) => op?.name ?? "")
        .filter((n: string) => n.length > 0)
        .sort();
      if (currentState.kind === "connected") {
        setState({ ...currentState, opsCount: cachedOpsCount, opsNames: cachedOpsNames });
      }
    }
    // THEME_CHANGE is handled by theme.ts's own listener.
  });
}

function bootstrap(): void {
  restoreFigmaTheme();
  const initial = detectInitialThemeWithSource();
  applyTheme(initial.theme);
  // Diagnostics: code.ts keeps the last report in clientStorage ("pos_ui_theme").
  parent.postMessage({ pluginMessage: { type: "UI_THEME", ...initial } }, "*");
  attachThemeListener();
  attachPluginMessageListener();
  attachOutboundRelay();
  initAgentPicker();
  populateStaticStrings();
  wireCopyButtons();
  wireWhyToggle();
  wireRetryButton();
  wireSetupToggle();
  wireDxtButton();
  wirePatSection();
  wireMismatchCopyButtons();
  activityLog = new ActivityLog($("activity-log"));
  activityLog.render();
  startVisibilityReporting(parent, document);
  void scanAndConnect();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap);
} else {
  bootstrap();
}
