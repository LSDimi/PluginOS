/**
 * The "how to install" block, shared by bootloader.html (what people see
 * before any server runs) and ui.html (disconnected view, and the folded
 * "Connect another AI app" in Settings). Injected at build time, so both
 * screens always say the same thing.
 *
 * Two paths, chosen by the app you talk to the AI in, not by vendor:
 *   - Claude Desktop: download one file (the self-contained .mcpb), no Terminal.
 *   - Any other app that runs local MCP servers: one command (configures
 *     Cursor and Claude Code), or the app's own MCP settings, then restart it.
 * Only apps `pluginos setup` really configures are named as done for you.
 *
 * No element ids (the block appears twice in ui.html). Buttons carry
 * data-open-url / data-copy-text, wired by both screens' scripts.
 */

const REPO = "https://github.com/LSDimi/pluginos";

/** The .mcpb that matches this plugin build: never `latest`, which may be older. */
function mcpbUrl(version) {
  return `${REPO}/releases/download/v${version}/pluginos.mcpb`;
}

function setupCommand(version) {
  return `npx -y pluginos@${version} setup`;
}

function serverCommand(version) {
  return `npx -y pluginos@${version}`;
}

function mcpConfig(version) {
  return JSON.stringify({
    mcpServers: { pluginos: { command: "npx", args: ["-y", `pluginos@${version}`] } },
  });
}

function escapeAttr(s) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function installCardsHtml(version) {
  const cmd = setupCommand(version);
  const cfg = mcpConfig(version);
  return `
<div class="install">
  <div class="install-card">
    <div class="install-title">Claude Desktop</div>
    <div class="install-sub">Download one file. No Terminal needed.</div>
    <ol class="install-steps">
      <li><button class="btn-primary" type="button" data-open-url="${escapeAttr(mcpbUrl(version))}">Download PluginOS for Claude</button></li>
      <li>Open <b>pluginos.mcpb</b> from your Downloads and choose <b>Install</b> in Claude.</li>
      <li>Come back here. This connects by itself.</li>
    </ol>
  </div>
  <div class="install-card">
    <div class="install-title">Another app on your computer</div>
    <div class="install-sub">Cursor, Claude Code, Codex, ChatGPT desktop, VS Code (Copilot), Windsurf and others.</div>
    <ol class="install-steps">
      <li>Run this in Terminal. It adds PluginOS to Cursor and Claude Code for you.<div class="step-action"><div class="code">${cmd}</div><button class="btn-icon" type="button" data-copy-text="${escapeAttr(cmd)}">Copy</button></div></li>
      <li>Using another app? Add PluginOS in its MCP settings (see "Set it up by hand" below).</li>
      <li>Quit the app completely and open it again. This connects by itself.</li>
    </ol>
    <details class="install-more">
      <summary>Set it up by hand</summary>
      <div class="install-sub"><b>ChatGPT desktop:</b> Settings → MCP servers → Add server → STDIO, with the command <code>${escapeAttr(serverCommand(version))}</code>.</div>
      <div class="install-sub"><b>Codex:</b> run <code>codex mcp add pluginos -- ${escapeAttr(serverCommand(version))}</code>.</div>
      <div class="install-sub"><b>Claude Code:</b> run <code>/plugin marketplace add LSDimi/pluginos</code>, then <code>/plugin install pluginos</code>.</div>
      <div class="install-sub"><b>Other apps</b> (VS Code, Windsurf…): add this to the app's MCP settings:</div>
      <div class="step-action"><div class="code">${escapeAttr(cfg)}</div><button class="btn-icon" type="button" data-copy-text="${escapeAttr(cfg)}">Copy</button></div>
    </details>
  </div>
  <div class="install-note">Web apps (ChatGPT or Claude in a browser tab) can't use PluginOS: they can't reach your computer. Use the desktop app.</div>
</div>`;
}

const INSTALL_CSS = `
.install { display: flex; flex-direction: column; gap: 10px; margin: 0 0 14px; }
.install-card { border: 1px solid var(--po-border); background: var(--po-step-bg); border-radius: var(--po-radius); padding: 12px; }
.install-title { font-size: 12px; font-weight: 600; color: var(--po-text); margin-bottom: 2px; }
.install-sub { font-size: 11px; line-height: 1.5; color: var(--po-text-sub); margin: 0 0 8px; }
.install-steps { margin: 0; padding-left: 18px; font-size: 11.5px; line-height: 1.5; color: var(--po-text); }
.install-steps li { margin: 0 0 6px; }
.install-steps li:last-child { margin-bottom: 0; }
.install-steps .btn-primary { width: 100%; }
.install-more { margin-top: 8px; font-size: 11px; color: var(--po-text-sub); }
.install-more summary { cursor: pointer; margin-bottom: 6px; }
.install-more code { font-family: var(--po-font-mono); font-size: 10.5px; }
.install-note { font-size: 10.5px; line-height: 1.5; color: var(--po-text-sub); }
`;

module.exports = { installCardsHtml, mcpbUrl, setupCommand, INSTALL_CSS };
