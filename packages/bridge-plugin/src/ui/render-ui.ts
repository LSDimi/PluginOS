// packages/bridge-plugin/src/ui/render-ui.ts
import {
  MAC_FINDER_TIP,
  ALREADY_IMPORTED_NOTE,
  REOPEN_PLUGIN_NOTE,
  RUN_INSTALL_NOTE,
  agentUpgradePrompt,
  isSemver,
  olderThan,
} from "@pluginos/shared";

export type RunningOp = {
  name: string;
  paramsPreview: string;
  startedAt: number;
};

export type AppState =
  | { kind: "disconnected" }
  | { kind: "connecting"; lastKnownPort: number | null }
  | {
      kind: "connected";
      file: { name: string; key: string };
      port: number;
      running: RunningOp | null;
      /** When true, Settings is shown over the connected view. */
      setupOpen?: boolean;
      /** Number of registered operations, reported by code.ts after connect. */
      opsCount?: number;
      /** Operation names for the expandable list under the count. */
      opsNames?: string[];
      /** The older of the panel's and code.js's versions, and the server's from SERVER_HELLO. */
      pluginVersion?: string;
      serverVersion?: string;
    }
  | {
      kind: "mismatch";
      reason: string;
      serverVersion: string;
      pluginVersion: string;
      command?: string;
      /** Real absolute manifest path from the server's hello; absent from an older daemon. */
      manifestPath?: string;
      /** The server's process.platform; the Finder tip shows on "darwin". */
      platform?: string;
    };

/**
 * The older of the panel's version and code.js's. The panel is served by the
 * server it first connected to, so code.js (loaded from disk when the plugin
 * started) can be older; a missing or non-semver code version is ignored.
 */
export function stalestVersion(uiVersion: string, codeVersion: string | undefined): string {
  if (codeVersion && isSemver(codeVersion) && isSemver(uiVersion)) {
    return olderThan(codeVersion, uiVersion) ? codeVersion : uiVersion;
  }
  return uiVersion;
}

/**
 * One-line note while connected to a server newer than this plugin (same
 * protocol): the daemon has refreshed the bridge files, but Figma keeps the
 * loaded code until the plugin runs again. A plugin imported from a
 * downloaded folder (not ~/.pluginos/bridge) is not refreshed, hence the
 * second sentence. Null when the plugin is current,
 * newer, or either version is not semver.
 */
export function updateNoteFor(state: AppState): string | null {
  if (state.kind !== "connected") return null;
  const { pluginVersion: plugin, serverVersion: server } = state;
  if (!plugin || !server || !isSemver(plugin) || !isSemver(server)) return null;
  if (!olderThan(plugin, server)) return null;
  return (
    `Update ready: close and reopen PluginOS Bridge to use ${server} (this is ${plugin}). ` +
    "Still showing after that? Import manifest.json again from the newest PluginOS download."
  );
}

export function pillStateFor(state: AppState): string {
  if (state.kind === "connected" && state.running) return "running";
  return state.kind;
}

export function pillTextFor(state: AppState): string {
  switch (state.kind) {
    case "disconnected":
      return "Not connected";
    case "connecting":
      return "Connecting…";
    case "connected":
      return state.running ? `Running ${state.running.name}` : "Connected";
    case "mismatch":
      return "Update needed";
  }
}

export function formatElapsed(ms: number): string {
  const safe = Math.max(0, ms);
  const s = safe / 1000;
  if (s < 60) return `${s.toFixed(1)}s elapsed`;
  const minutes = Math.floor(s / 60);
  const seconds = Math.floor(s % 60);
  return `${minutes}m ${seconds}s elapsed`;
}

function el(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`renderUI: missing element #${id}`);
  return node;
}

export function renderUI(state: AppState): void {
  // 1. Status pill
  const pill = el("status-pill");
  pill.dataset.state = pillStateFor(state);
  el("status-text").textContent = pillTextFor(state);

  // 2. Top-level views. While connected, the header toggle opens Settings
  // (comments token, version, "connect another AI app") over the main view.
  const setupOpen = state.kind === "connected" && state.setupOpen === true;
  el("view-disconnected").hidden = state.kind !== "disconnected" && state.kind !== "connecting";
  el("view-connected").hidden = state.kind !== "connected" || setupOpen;
  const settings = document.getElementById("view-settings");
  if (settings) settings.hidden = !setupOpen;
  el("view-mismatch").hidden = state.kind !== "mismatch";

  // 2b. Manual-retry button: a port scan can take several seconds, and a
  // silent button reads as broken. Reflect the in-flight scan on the button
  // itself. Irrelevant while connected (setup panel open), so hide it there.
  // (Null-guarded: the button only exists in the disconnected view.)
  const checkBtn = document.getElementById("btn-check") as HTMLButtonElement | null;
  if (checkBtn) {
    const scanning = state.kind === "connecting";
    checkBtn.disabled = scanning;
    checkBtn.textContent = scanning ? "Checking…" : "Check again";
    checkBtn.hidden = state.kind === "connected";
  }

  // 2c. Header setup toggle: only meaningful while connected.
  const setupBtn = document.getElementById("btn-setup") as HTMLButtonElement | null;
  if (setupBtn) {
    setupBtn.hidden = state.kind !== "connected";
    setupBtn.textContent = setupOpen ? "◀ Done" : "⚙ Settings";
  }

  // 2d. Update-ready note (connected view only; null-guarded like the rest).
  const noteEl = document.getElementById("update-note");
  if (noteEl) {
    const note = updateNoteFor(state);
    noteEl.hidden = note === null;
    noteEl.textContent = note ?? "";
  }

  // 3. Connected sub-blocks
  if (state.kind === "connected") {
    el("file-name").textContent = state.file.name;
    el("port-url").textContent = `localhost:${state.port}`;
    const opsEl = document.getElementById("ops-count");
    if (opsEl) opsEl.textContent = state.opsCount !== undefined ? String(state.opsCount) : "—";
    const opsList = document.getElementById("ops-list");
    if (opsList) {
      opsList.textContent = "";
      for (const name of state.opsNames ?? []) {
        const row = document.createElement("div");
        row.className = "ops-item";
        row.textContent = name;
        opsList.appendChild(row);
      }
    }
    el("running-block").hidden = state.running === null;
    el("idle-block").hidden = state.running !== null;
    if (state.running) {
      el("run-op").textContent = state.running.name;
      el("run-params").textContent = state.running.paramsPreview;
      el("run-elapsed").textContent = formatElapsed(Date.now() - state.running.startedAt);
    }
  } else {
    // Defensive: explicitly hide running-block when not connected
    el("running-block").hidden = true;
  }

  // 4. Mismatch view text + command
  if (state.kind === "mismatch") {
    el("mismatch-text").textContent =
      `Server ${state.serverVersion} doesn't match plugin ${state.pluginVersion}. ${state.reason}`;
    // The server refreshes imported bridge files only upward, so reopening
    // helps only when this plugin is older than the server.
    const autoUpdates =
      isSemver(state.pluginVersion) &&
      isSemver(state.serverVersion) &&
      olderThan(state.pluginVersion, state.serverVersion);
    const setText = (id: string, text: string): void => {
      const node = document.getElementById(id);
      if (node) node.textContent = text;
    };
    setText("mismatch-reopen", autoUpdates ? REOPEN_PLUGIN_NOTE : RUN_INSTALL_NOTE);
    setText(
      "mismatch-step1-label",
      autoUpdates ? "Still showing this? Update the bridge files" : "Update the bridge files"
    );
    setText(
      "mismatch-step2-label",
      autoUpdates
        ? "Not imported from this folder? Import it in Figma"
        : "Re-import the plugin in Figma"
    );
    if (state.command !== undefined) {
      const cmdEl = document.getElementById("mismatch-cmd");
      if (cmdEl) cmdEl.textContent = state.command;
    }
    // Real path when the daemon sent one; else the markup's own text stays.
    if (state.manifestPath) {
      const pathEl = document.getElementById("mismatch-path");
      if (pathEl) pathEl.textContent = state.manifestPath;
    }
    const tip = document.getElementById("mismatch-tip");
    if (tip) {
      tip.textContent = MAC_FINDER_TIP;
      tip.hidden = state.platform !== "darwin";
    }
    const already = document.getElementById("mismatch-already");
    if (already) already.textContent = ALREADY_IMPORTED_NOTE;
    const promptBtn = document.getElementById("btn-copy-prompt");
    if (promptBtn) promptBtn.dataset.copyText = agentUpgradePrompt(state.serverVersion);
  }
}

export type SessionsPayload = {
  sessions: Array<{ label: string; targetsThisFile: boolean; activity: string | null }>;
  lastEdit: { label: string; at: string; revertable: boolean } | null;
};

/** "just now" under a minute, then "N min ago", "N h ago", "N d ago". "" for an unparseable time. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

/**
 * Session rows and the last-edit footer (spec 6.12). Labels are set with
 * textContent only. Missing panel elements make this a no-op.
 */
export function renderSessions(
  payload: SessionsPayload | null,
  fileName: string,
  now: number = Date.now()
): void {
  const block = document.getElementById("sessions-block");
  const rows = document.getElementById("session-rows");
  const footer = document.getElementById("last-edit");
  if (!block || !rows || !footer) return;
  const sessions = payload?.sessions ?? [];
  block.hidden = sessions.length === 0;
  const wasOpen = rows.querySelector("details")?.open === true;
  rows.textContent = "";

  // Same label and same state collapse into one row marked "×N".
  // Targeting rows show activity, so they group by label + activity; the
  // folded ones show no state, so they group by label alone.
  const collapse = (list: typeof sessions) => {
    const groups: Array<{ s: (typeof sessions)[number]; n: number }> = [];
    for (const s of list) {
      const g = groups.find(
        (x) =>
          x.s.label === s.label &&
          (!s.targetsThisFile || (x.s.activity ?? "idle") === (s.activity ?? "idle"))
      );
      if (g) g.n++;
      else groups.push({ s, n: 1 });
    }
    return groups;
  };
  const addRow = (parent: HTMLElement, s: (typeof sessions)[number], n: number) => {
    const row = document.createElement("div");
    row.className = s.targetsThisFile ? "session-row targets" : "session-row";
    const status = s.targetsThisFile
      ? `${s.activity ?? "idle"} · target: ${fileName}`
      : "not targeting this file";
    row.textContent = `${s.targetsThisFile ? "●" : "○"} ${s.label} ${status}${n > 1 ? ` ×${n}` : ""}`;
    parent.appendChild(row);
  };

  // Only sessions that target this file get a row; the rest fold into one line.
  for (const g of collapse(sessions.filter((x) => x.targetsThisFile))) addRow(rows, g.s, g.n);
  const others = sessions.filter((x) => !x.targetsThisFile);
  if (others.length > 0) {
    const details = document.createElement("details");
    details.className = "session-others";
    details.open = wasOpen;
    const summary = document.createElement("summary");
    summary.textContent = `${others.length} other agent ${others.length === 1 ? "session" : "sessions"} connected`;
    details.appendChild(summary);
    for (const g of collapse(others)) addRow(details, g.s, g.n);
    rows.appendChild(details);
  }
  const le = payload?.lastEdit ?? null;
  footer.hidden = le === null;
  if (le) {
    const when = relativeTime(le.at, now);
    footer.textContent = `Last edit: ${le.label}${when ? ` · ${when}` : ""}${le.revertable ? " · revertable" : ""}`;
  }
}
