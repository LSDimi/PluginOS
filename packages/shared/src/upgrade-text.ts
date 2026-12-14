// Wording shared by every screen that tells a user to update the bridge plugin
// (the server's legacy upgrade page, the plugin's mismatch view, `pluginos
// install`), so the three never drift apart.

export const MAC_FINDER_TIP =
  "The .pluginos folder is hidden in Finder: in the file picker press ⌘⇧G and paste the path.";

export const ALREADY_IMPORTED_NOTE =
  "Already imported PluginOS Bridge from this folder? Just run it again after step 1.";

/** Same note for the install command, which has no numbered steps. */
export const ALREADY_IMPORTED_NOTE_CLI =
  "Already imported PluginOS Bridge from this folder? Just run it again.";

/**
 * First thing the plugin's update screen says when the plugin is OLDER than
 * the server: the daemon refreshes the imported bridge files when it starts,
 * so reopening the plugin is usually enough. The install command stays as
 * the fallback.
 */
export const REOPEN_PLUGIN_NOTE =
  "Close and reopen PluginOS Bridge: its files update automatically.";

/** What the update screen says otherwise (plugin newer, or versions unknown). */
export const RUN_INSTALL_NOTE = "Run the install command below, then run PluginOS Bridge again.";

/** The install command, pinned to the server's own version (never @latest). */
export function upgradeCommand(version: string): string {
  return `npx -y pluginos@${version} install`;
}

/** What the "Copy prompt for your AI agent" button copies. */
export function agentUpgradePrompt(version: string): string {
  return `Update the PluginOS Figma bridge: run "${upgradeCommand(version)}" in a terminal, then tell me to run PluginOS Bridge again in Figma.`;
}
