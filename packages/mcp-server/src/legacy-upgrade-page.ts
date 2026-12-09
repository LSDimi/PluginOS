/**
 * Served to pre-1.0 Figma plugins that fetch a bare /ui.html. Their bootloader
 * document.write()s whatever comes back, so this page must be self-contained.
 * It opens the link via the same `open-external` postMessage the bootloader
 * uses (code.ts calls figma.openExternal); a plain <a href> would navigate the
 * plugin iframe.
 */
export const LEGACY_UPGRADE_URL =
  "https://github.com/LSDimi/PluginOS/blob/main/INSTALL.md#migrating-from-0x";

export const LEGACY_UPGRADE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>PluginOS 1.0 needs the updated Figma plugin</title>
<style>
  body { font: 13px/1.5 system-ui, sans-serif; margin: 0; padding: 20px; color: var(--figma-color-text, #222); background: var(--figma-color-bg, #fff); }
  h1 { font-size: 15px; margin: 0 0 8px; }
  p { margin: 0 0 12px; }
  button { font: inherit; padding: 6px 12px; border-radius: 6px; border: 1px solid #888; background: transparent; color: inherit; cursor: pointer; }
</style>
</head>
<body>
<h1>PluginOS 1.0 needs the updated Figma plugin</h1>
<p>The PluginOS server on this computer is version 1.0, but the PluginOS Bridge plugin you opened in Figma is older.</p>
<p>Install the updated plugin, then run it again.</p>
<button id="upgrade" data-url="${LEGACY_UPGRADE_URL}">Open upgrade instructions</button>
<script>
document.getElementById('upgrade').addEventListener('click', function () {
  var url = this.getAttribute('data-url');
  parent.postMessage({ pluginMessage: { type: 'open-external', url: url } }, '*');
});
</script>
</body>
</html>
`;
