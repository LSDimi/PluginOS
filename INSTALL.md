# Installing PluginOS

PluginOS has two parts. Install both:

- **An MCP server** that runs on your computer next to your AI agent (Claude Code, Claude Desktop, Cursor or another MCP client).
- **The PluginOS Bridge plugin** that runs inside Figma.

Claude.ai on the web cannot reach local MCP servers, so it is not supported. Use Claude Desktop, Claude Code or another local client.

PluginOS 1.0 is out. Listings that are not live yet say `Coming soon`; until then use the manual path in that section. PluginOS is in the MCP Registry as `io.github.LSDimi/pluginos`.

| You're using           | Install                                                                          | Status      |
| ---------------------- | -------------------------------------------------------------------------------- | ----------- |
| Claude Code            | [Marketplace](#claude-code)                                                      | Available   |
| Claude Desktop         | [Anthropic directory](#claude-desktop)                                           | Coming soon |
| Claude Desktop         | [Download `pluginos-claude-desktop.zip`](#claude-desktop) (one zip, no terminal) | Available   |
| Cursor                 | [Cursor marketplace](#cursor)                                                    | Coming soon |
| ChatGPT desktop, Codex | [Add it in their MCP settings](#manual-setup)                                    | Available   |
| Figma                  | [Figma Community plugin](#figma-plugin)                                          | In review   |

---

## Claude Code

Paste both commands into Claude Code:

```
/plugin marketplace add LSDimi/pluginos
/plugin install pluginos
```

The MCP server and the `pluginos-figma` skill register automatically. Then [install the Figma plugin](#figma-plugin).

Updates: Claude Code leaves auto-update off for marketplaces outside Anthropic's own. Turn it on in `/plugin` > **Marketplaces** > `pluginos`, or update by hand with `/plugin marketplace update pluginos`. Each PluginOS release changes the plugin version, so either way picks it up.

---

## Claude Desktop

**Anthropic directory:** Coming soon. <!-- LAUNCH: replace with the live link -->

Until it is live, install it by hand. No terminal and no Node.js needed.

**Easiest: one zip.** Download [`pluginos-claude-desktop.zip`](https://github.com/LSDimi/pluginos/releases/latest/download/pluginos-claude-desktop.zip). It holds `pluginos.mcpb`, the Figma plugin (folder `PluginOS for Figma`) and a `Start here.txt` with these steps. Move the unzipped `PluginOS` folder somewhere you keep it (Figma runs the plugin from it), double-click `pluginos.mcpb`, then import `PluginOS for Figma/manifest.json` in Figma (step 4 below). To update, download the new zip, install its `.mcpb` and put the new `PluginOS` folder where the old one was.

**Or the single file**, which installs the plugin files into `~/.pluginos/bridge` and updates them on its own:

1. Download [`pluginos.mcpb`](https://github.com/LSDimi/pluginos/releases/latest/download/pluginos.mcpb) from the latest GitHub release.
2. Double-click the file. Claude Desktop opens an install dialog. Choose **Install**.
3. PluginOS starts right away and, the first time, opens Finder (File Explorer on Windows) on `manifest.json` and copies its path.
4. In Figma desktop, open a file you can edit and choose **Plugins > Development > Import plugin from manifest...**. Drag `manifest.json` from the Finder window into Figma's file window and click Open. (Or press Cmd+Shift+G in that window, paste the path, Open.)
5. Run **Plugins > Development > PluginOS Bridge** and wait for "Connected".
6. Ask Claude about the file. When it asks to use PluginOS, choose **Always allow** so it doesn't ask again at every step.

Updates arrive as a new `.mcpb`: install it the same way. (`pluginos.dxt` is the same file under its old name, for older Claude Desktop versions.)

---

## Cursor

**Cursor marketplace:** Coming soon. <!-- LAUNCH: replace with the live link -->

Until it is live:

```bash
npx pluginos install --with-agent cursor
```

This installs the bridge plugin files and writes the MCP server entry into `~/.cursor/mcp.json`, keeping any other servers you have. Restart Cursor. The "Add to Cursor" button in the [README](README.md) does the server half in one click.

Then [install the Figma plugin](#figma-plugin).

---

## Figma plugin

**Figma Community:** In review. Until then, import it once with the steps below. <!-- LAUNCH: replace with the live link -->

When it is live, install it from its Community page, then run it from **Plugins > PluginOS Bridge**.

Until then, set it up from your terminal:

```bash
npx pluginos setup
```

`setup` installs the bridge plugin files, offers to add PluginOS to the agents it finds (Cursor, Claude Desktop; for Claude Code it prints the two `/plugin` commands), then shows the manifest in Finder (Explorer on Windows) and copies its path. Add `--yes` to write the agent configs without asking.

It ends with the next steps, in order: quit and reopen the AI app it just configured (it only loads PluginOS after a full restart), import the plugin in Figma, run it, then ask your AI app something.

In Figma desktop: **Plugins > Development > Import plugin from manifest...**. (The same window opens from the toolbar at the bottom of a file: **Actions > Plugins & widgets > Import from manifest...**. Newer Figma versions may call the menu item **Import new plugin from manifest...**.) Drag `manifest.json` from the Finder window setup opened into Figma's file window and click Open, or press Cmd+Shift+G there, paste the path (already copied) and click Open. Run **PluginOS Bridge**. The path is `~/.pluginos/bridge/manifest.json`; on Windows it is `%USERPROFILE%\.pluginos\bridge\manifest.json` (paste it into the File name box). On a Mac the `.pluginos` folder is hidden in the file picker, which is why you drag the file in or paste the path.

You only import once. After that the files update automatically: when a newer PluginOS server starts, it refreshes `~/.pluginos/bridge/`, and Figma loads the new files the next time you run the plugin. Check everything with `npx pluginos doctor`.

`npx pluginos install` still installs only the bridge files, without the agent and Finder steps.

No terminal? The Claude Desktop zip (`pluginos-claude-desktop.zip`) has the plugin in it, and `pluginos.mcpb` alone installs the plugin files for you. For other apps, download `pluginos-bridge-v<version>.zip` from the GitHub release, unzip it, and import the `manifest.json` inside.

Open the plugin in each Figma file you want the agent to use. It reconnects on its own after that.

---

## Verify

1. Open PluginOS Bridge in Figma. The status pill turns green ("Connected") within a few seconds.
2. In your agent, ask it to run `get_status`. It should list your open file.
3. Ask: "What's in my open Figma file?"

If a tool result says "No plugin connected", open the plugin in Figma and try again.

---

## Undo agent changes

- **`revert`.** Ask your agent to run `revert` (use `journal` to list entries first). It restores only values nobody changed since, reports the rest as `skipped`, and never recreates removed nodes or deletes work a human added to a created node.
- **Checkpoints.** Before an agent session's first write to a file, and before every bulk apply, PluginOS saves a named version: `PluginOS · <session label> · <op>`. Restore it from Figma's version history (File → Show version history) to undo anything `revert` cannot, such as deleted nodes. Set `PLUGINOS_CHECKPOINTS=off` in the MCP server's environment to disable the automatic ones. In a view-only file saving fails; the write then fails with Figma's own error.
- **Bulk writes** (over 25 nodes or more than 1 page) return a plan first and change nothing until the agent applies it with `plan_id`.
- **Agents do not move your view.** `execute_figma` throws `PLUGINOS_FOCUS_GUARD` on page, selection or viewport changes; only the `reveal` op does that, when you ask. `execute_figma` with `readOnly: true` cannot write at all.

---

<a id="migrating-from-0x"></a>

## Upgrading from 0.x

Old 0.x servers and Claude Desktop extensions keep running until you remove them.

1. Update the Claude Desktop extension (`pluginos.dxt`, now `pluginos.mcpb`), the Claude Code plugin (run `claude plugin update pluginos`, or use `/plugin` in Claude Code and choose update) and any config that pins `pluginos@0.x` to 1.x.
2. Update the Figma plugin to the 1.x version. A 0.x Figma plugin shows "PluginOS 1.0 needs the updated Figma plugin" against a 1.x server. Install the one that matches your server:

<!-- bridge-install-install-md:start -->

**Update the Figma plugin.** Install the plugin that matches the version your Claude Code or Cursor install runs:

```bash
npx -y pluginos@1.0.0 install
```

Then in Figma: **Plugins → Development → Import plugin from manifest…** and choose `~/.pluginos/bridge/manifest.json`.

- On a Mac the `.pluginos` folder is hidden in Finder: in the file picker press ⌘⇧G and paste the path (`npx pluginos install` prints it). On Windows it is `%USERPROFILE%\.pluginos\bridge\manifest.json`.
- Already imported PluginOS Bridge from this folder? Just run it again after the install command; no need to import it twice.

<!-- bridge-install-install-md:end -->

3. Run the check:

```bash
npx pluginos doctor
```

---

## Troubleshooting

First, run:

```bash
npx pluginos doctor
```

It lists stale pins, old extensions and legacy servers, and what holds the ports. `npx pluginos doctor --fix` repairs them after a y/n prompt per item (terminal only). Then the specific cases:

**Plugin shows "Not connected" forever.**
The MCP server isn't running. Confirm your agent tool is open and the install above is complete. The bridge plugin cannot start the server itself — it's sandboxed.

**Plugin shows "Update needed".**
Bridge plugin and MCP server are on incompatible versions. Click the **Copy** button next to the update command in the plugin pane, paste it into a terminal, and re-run.

Manual equivalent: `npx pluginos@latest install` to refresh both halves.

**Plugin shows "PluginOS 1.0 needs the updated Figma plugin".**
An old (0.x) Figma plugin reached a 1.x server. Update the plugin (see [Upgrading from 0.x](#upgrading-from-0x)). The same page appears if you still run a 0.x server alongside: update the plugin, or quit the 0.x app.

**`PLUGINOS_READ_ONLY unavailable: update the PluginOS bridge plugin`.**
After upgrading PluginOS, reopen the bridge plugin in the file: if you imported it from `~/.pluginos/bridge/`, the new server has already updated its files. Otherwise re-run `npx pluginos install` (or re-import the plugin from `~/.pluginos/bridge/manifest.json`), then reopen it. Until then `readOnly: true` calls are refused in that file and nothing runs. `get_status` lists the files whose plugin needs the update under `pluginUpdateNeeded`.

**Port conflict — "All PluginOS ports in use".**
PluginOS scans plugin ports 9500–9510 and uses control port 9499 (override with `PLUGINOS_CONTROL_PORT`). Run `npx pluginos doctor` to see what is holding them.

**Multiple Figma files connected.**
Each agent session has its own target file. Run `list_files` to see what's connected, then pick one by name: `list_files {use: "<name>"}`, or pass `file` on `run_operation` / `execute_figma`. No Figma URLs needed. A session never writes to another session's file unless it names that file: it writes only to the file it chose, or to the only open file when no other session targets it. A target that is reconnecting is waited for, never swapped, and if a different file turns up under the target's id (a duplicated file) writes stop until it is chosen again. With several files open and no target, writes ask (or error) and reads use the most recently active file with a note. Writes are `execute_figma` and any `run_operation` op not known to be read-only. Files keep working in background Figma tabs.

**Stale pins, old extensions, or legacy 0.x servers.**
Run `npx pluginos doctor`. It explains what is out of date, and `npx pluginos doctor --fix` repairs it after a y/n prompt per item (terminal only). `get_status` also explains legacy servers when no file is connected.

---

## One shared server

One daemon per machine serves every session (Claude Code, Claude Desktop apps such as "Claude" and "Steve", Cursor). State lives in `~/.pluginos/v1/`. Sessions on any 1.x version share it; a newer 1.x takes over at an idle moment without dropping sessions.

---

## Manual setup

Start with:

```bash
npx pluginos setup
```

It installs the bridge plugin files, sets up Cursor and Claude Desktop if it finds them (asking first; `--yes` skips the questions), prints the Claude Code `/plugin` commands, and walks you through the one-time Figma import. After that first import the bridge files update automatically.

For any other MCP host:

```bash
npx pluginos install --with-agent generic
```

This installs the bridge plugin files and prints the MCP config JSON for you to copy into your agent's config file. Restart your agent. Then [install the Figma plugin](#figma-plugin).

`npx pluginos install` alone installs only the bridge plugin files into `~/.pluginos/bridge/`.

For Claude Desktop without a terminal, use the `pluginos.mcpb` file from the [latest release](https://github.com/LSDimi/pluginos/releases/latest) ([steps](#claude-desktop)).

Web apps (ChatGPT or Claude in a browser tab) can't use PluginOS: they only connect to servers on the internet, and PluginOS runs on your computer next to Figma.

**ChatGPT desktop and Codex** share one MCP list. In the ChatGPT desktop app: **Settings > MCP servers > Add server**, choose STDIO, command `npx -y pluginos@latest`. In a terminal: `codex mcp add pluginos -- npx -y pluginos@latest`. Then restart the app.

---

## For teams: private/org plugin distribution

To make PluginOS Bridge available to every designer in your org without manual install:

1. In Figma, open **Organization Settings → Plugins**.
2. Upload `~/.pluginos/bridge/` contents (or the contents of `pluginos-bridge-v<version>.zip` from GitHub releases) as a private plugin.
3. All org members see it under their Plugins menu.

The MCP server still installs per user — that's the part that runs locally next to the agent.

---

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) to build and test from source.
