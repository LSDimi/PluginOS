# Installing PluginOS

PluginOS has two halves: **the Figma plugin** (runs inside Figma) and **the MCP server** (runs alongside your agent tool). Install both.

| You're using       | Install method                                            | Time |
| ------------------ | --------------------------------------------------------- | ---- |
| Claude Desktop     | [Double-click `pluginos.dxt`](#claude-desktop)            | 30 s |
| Claude Code        | [`/plugin marketplace add LSDimi/pluginos`](#claude-code) | 30 s |
| Cursor             | [`npx pluginos install --with-agent cursor`](#cursor)     | 45 s |
| Any other MCP host | [`npx pluginos install`](#any-other-mcp-host)             | 60 s |

---

## Claude Desktop

1. Download [`pluginos.dxt`](https://github.com/LSDimi/pluginos/releases/latest) from the latest release.
2. Double-click the file. Claude Desktop opens an install dialog — confirm.
3. Restart Claude Desktop.

The MCP server auto-starts. To install the bridge plugin in Figma:

```bash
npx pluginos install
```

Then in Figma: **Plugins → Development → Import plugin from manifest** → `~/.pluginos/bridge/manifest.json`.

---

## Claude Code

Paste both commands into Claude Code:

```
/plugin marketplace add LSDimi/pluginos
/plugin install pluginos
```

The MCP server registers automatically. To install the bridge plugin in Figma:

```bash
npx pluginos install
```

Then in Figma: **Plugins → Development → Import plugin from manifest** → `~/.pluginos/bridge/manifest.json`.

---

## Cursor

```bash
npx pluginos install --with-agent cursor
```

This installs the bridge plugin AND writes the MCP server entry into `~/.cursor/mcp.json` (preserving any other servers you have). Restart Cursor.

Then in Figma: **Plugins → Development → Import plugin from manifest** → `~/.pluginos/bridge/manifest.json`.

---

## Any other MCP host

```bash
npx pluginos install --with-agent generic
```

This installs the bridge plugin and prints the MCP config JSON for you to copy into your agent's config file. Restart your agent.

Then in Figma: **Plugins → Development → Import plugin from manifest** → `~/.pluginos/bridge/manifest.json`.

---

## Verifying the install

1. Open the PluginOS Bridge plugin in Figma. The status pill should turn green ("Connected") within a few seconds.
2. In your agent, ask: "list available pluginos operations". You should get a list of operations and their categories.

---

## Undo agent changes

- **`revert`.** Ask your agent to run `revert` (use `journal` to list entries first). It restores only values nobody changed since, reports the rest as `skipped`, and never recreates removed nodes or deletes work a human added to a created node.
- **Checkpoints.** Before an agent session's first write to a file, and before every bulk apply, PluginOS saves a named version: `PluginOS · <session label> · <op>`. Restore it from Figma's version history (File → Show version history) to undo anything `revert` cannot, such as deleted nodes. Set `PLUGINOS_CHECKPOINTS=off` in the MCP server's environment to disable the automatic ones. In a view-only file saving fails; the write then fails with Figma's own error.
- **Bulk writes** (over 25 nodes or more than 1 page) return a plan first and change nothing until the agent applies it with `plan_id`.
- **Agents do not move your view.** `execute_figma` throws `PLUGINOS_FOCUS_GUARD` on page, selection or viewport changes; only the `reveal` op does that, when you ask. `execute_figma` with `readOnly: true` cannot write at all.

## Troubleshooting

**Plugin shows "Not connected" forever.**
The MCP server isn't running. Confirm your agent tool is open and the install above is complete. The bridge plugin cannot start the server itself — it's sandboxed.

**Plugin shows "Update needed".**
Bridge plugin and MCP server are on incompatible versions. Click the **Copy** button next to the update command in the plugin pane, paste it into a terminal, and re-run.

Manual equivalent: `npx pluginos@latest install` to refresh both halves.

**Plugin shows "PluginOS 1.0 needs the updated Figma plugin".**
An old (0.x) Figma plugin reached a 1.x server. Update the plugin (see Migrating from 0.x above). The same page appears if you still run a 0.x server alongside: update the plugin, or quit the 0.x app.

**`PLUGINOS_READ_ONLY unavailable: update the PluginOS bridge plugin`.**
After upgrading PluginOS, update the bridge plugin too: re-run `npx pluginos install` (or re-import the plugin from `~/.pluginos/bridge/manifest.json`), then reopen it in the file. Until then `readOnly: true` calls are refused in that file and nothing runs. `get_status` lists the files whose plugin needs the update under `pluginUpdateNeeded`.

**Port conflict — "All PluginOS ports in use".**
PluginOS scans plugin ports 9500–9510 and uses control port 9499 (override with `PLUGINOS_CONTROL_PORT`). Run `npx pluginos doctor` to see what is holding them.

**Multiple Figma files connected.**
Each agent session has its own target file. Run `list_files` to see what's connected, then pick one by name: `list_files {use: "<name>"}`, or pass `file` on `run_operation` / `execute_figma`. No Figma URLs needed. A session never writes to another session's file unless it names that file: it writes only to the file it chose, or to the only open file when no other session targets it. A target that is reconnecting is waited for, never swapped, and if a different file turns up under the target's id (a duplicated file) writes stop until it is chosen again. With several files open and no target, writes ask (or error) and reads use the most recently active file with a note. Writes are `execute_figma` and any `run_operation` op not known to be read-only. Files keep working in background Figma tabs.

**Stale pins, old extensions, or legacy 0.x servers.**
Run `npx pluginos doctor`. It explains what is out of date, and `npx pluginos doctor --fix` repairs it after a y/n prompt per item (terminal only). `get_status` also explains legacy servers when no file is connected.

---

## One shared server

One daemon per machine serves every session (Claude Code, Claude Desktop apps such as "Claude" and "Steve", Cursor). State lives in `~/.pluginos/v1/`. Sessions on any 1.x version share it; a newer 1.x takes over at an idle moment without dropping sessions.

## Migrating from 0.x

Old 0.x servers and Claude Desktop extensions keep running until you remove them. Update the Claude Desktop extension (`pluginos.dxt`) and any config pins to 1.x, then run `npx pluginos doctor`.

### Update the Figma plugin

<!-- bridge-install-install-md:start -->

**Update the Figma plugin.** Install the plugin that matches the version your Claude Code or Cursor install runs:

```bash
npx -y pluginos@1.0.0-beta.4 install
```

Then in Figma: **Plugins → Development → Import plugin from manifest…** and choose `~/.pluginos/bridge/manifest.json`.

- On a Mac the `.pluginos` folder is hidden in Finder: in the file picker press ⌘⇧G and paste the path (`npx pluginos install` prints it). On Windows it is `%USERPROFILE%\.pluginos\bridge\manifest.json`.
- Already imported PluginOS Bridge from this folder? Just run it again after the install command; no need to import it twice.

<!-- bridge-install-install-md:end -->

---

## For teams: private/org plugin distribution

To make PluginOS Bridge available to every designer in your org without manual install:

1. In Figma, open **Organization Settings → Plugins**.
2. Upload `~/.pluginos/bridge/` contents (or the contents of `pluginos-bridge-v<version>.zip` from GitHub releases) as a private plugin.
3. All org members see it under their Plugins menu.

The MCP server still installs per user — that's the part that runs locally next to the agent.
