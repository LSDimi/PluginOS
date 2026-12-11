import {
  MAC_FINDER_TIP,
  ALREADY_IMPORTED_NOTE,
  upgradeCommand,
  agentUpgradePrompt,
} from "@pluginos/shared";
import { displayManifestPath } from "./bridge-paths.js";

/**
 * Served to pre-1.0 Figma plugins that fetch a bare /ui.html. Their bootloader
 * document.write()s whatever comes back, so this page must be self-contained.
 * It opens the link via the same `open-external` postMessage the bootloader
 * uses (code.ts calls figma.openExternal); a plain <a href> would navigate the
 * plugin iframe.
 */
export const LEGACY_UPGRADE_URL =
  "https://github.com/LSDimi/PluginOS/blob/main/INSTALL.md#migrating-from-0x";

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export interface LegacyUpgradeOptions {
  /** Test seam: defaults to the real platform. */
  platform?: NodeJS.Platform;
}

export function legacyUpgradeHtml(serverVersion: string, opts: LegacyUpgradeOptions = {}): string {
  const v = escapeHtml(serverVersion);
  const platform = opts.platform ?? process.platform;
  const command = escapeHtml(upgradeCommand(serverVersion));
  const path = escapeHtml(displayManifestPath(platform));
  const prompt = escapeHtml(agentUpgradePrompt(serverVersion));
  const tip = platform === "darwin" ? `<p class="hint">${escapeHtml(MAC_FINDER_TIP)}</p>\n` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>PluginOS 1.0 needs the updated Figma plugin</title>
<style>
  body { font: 13px/1.5 system-ui, sans-serif; margin: 0; padding: 20px; color: var(--figma-color-text, #222); background: var(--figma-color-bg, #fff); }
  h1 { font-size: 15px; margin: 0 0 8px; }
  p { margin: 0 0 12px; }
  .hint { font-size: 12px; opacity: 0.8; }
  code { font-family: ui-monospace, monospace; word-break: break-all; }
  .row { display: flex; gap: 8px; align-items: flex-start; margin: 0 0 12px; }
  .row code { flex: 1; }
  button { font: inherit; padding: 6px 12px; border-radius: 6px; border: 1px solid #888; background: transparent; color: inherit; cursor: pointer; }
</style>
</head>
<body>
<h1>PluginOS 1.0 needs the updated Figma plugin</h1>
<p>The PluginOS server on this computer is version ${v}, but the PluginOS Bridge plugin you opened in Figma is older.</p>
<p>1. In a terminal, run:</p>
<div class="row"><code id="cmd">${command}</code><button data-copy="cmd">Copy</button></div>
<p>2. In Figma: Plugins &rarr; Development &rarr; Import plugin from manifest, then choose:</p>
<div class="row"><code id="path">${path}</code><button data-copy="path">Copy</button></div>
${tip}<p class="hint">${escapeHtml(ALREADY_IMPORTED_NOTE)}</p>
<p>Then run the plugin again.</p>
<p><button data-copy="prompt">Copy prompt for your AI agent</button></p>
<code id="prompt" hidden style="display:block;margin:0 0 12px">${prompt}</code>
<button id="upgrade" data-url="${LEGACY_UPGRADE_URL}">Open upgrade instructions</button>
<script>
function selectText(el) {
  var r = document.createRange();
  r.selectNodeContents(el);
  var s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function copyFrom(id, btn) {
  var el = document.getElementById(id);
  var text = el.textContent;
  var label = btn.textContent;
  function done(ok) {
    if (!ok) { el.hidden = false; selectText(el); }
    btn.textContent = ok ? 'Copied' : 'Press Cmd/Ctrl+C to copy';
    setTimeout(function () { btn.textContent = label; }, 1500);
  }
  function fallback() {
    // The plugin iframe may not grant the async clipboard API: try execCommand
    // on a temporary textarea, else leave the text selected for the user.
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    done(ok);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () { done(true); }, fallback);
  } else {
    fallback();
  }
}
Array.prototype.forEach.call(document.querySelectorAll('[data-copy]'), function (b) {
  b.addEventListener('click', function () { copyFrom(b.getAttribute('data-copy'), b); });
});
document.getElementById('upgrade').addEventListener('click', function () {
  var url = this.getAttribute('data-url');
  parent.postMessage({ pluginMessage: { type: 'open-external', url: url } }, '*');
});
</script>
</body>
</html>
`;
}
