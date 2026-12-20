# Changelog

All notable changes to PluginOS are documented here. Versions are kept in lockstep across `mcp-server`, `shared`, `bridge-plugin`, and `claude-plugin` (see `scripts/check-version-lockstep.cjs`).

## Unreleased

- **Development checks.** Root `typecheck` now also covers the Claude plugin package (its scripts and tests had type errors no check caught). The bridge storage tests now pass on Node 25, which ships its own `localStorage`.

## 1.0.0 — 2026-12-15

The first stable 1.x release. It rolls up 1.0.0-beta.1 to beta.12, listed below in detail.

- **One shared server for every agent.** Claude Code, Claude Desktop, Cursor and any other MCP client share one server per machine, and each session picks its own Figma file by name. A session never writes to a file it did not choose. A newer 1.x takes over at an idle moment without dropping sessions. `npx pluginos doctor` finds stale pins, old extensions and 0.x servers, and `--fix` repairs them.
- **Install in one command.** `npx pluginos setup` installs the Figma plugin files and offers to add PluginOS to Cursor, Claude Desktop and Claude Code. Until the plugin connects, the agent tells the user exactly what is left (run setup, import the plugin in Figma, or just run it), and the first time it shows the plugin file in Finder or File Explorer. The imported plugin updates itself when the server is newer, and the panel says when to reopen it.
- **Claude Desktop installs from one file.** `pluginos.mcpb` carries the server and the Figma plugin files and runs on Claude Desktop's own Node.js, so it needs no terminal. On its first start it puts the plugin files in place and shows `manifest.json` in Finder, to drag into Figma's import window. The plugin's first screen waits for your AI app and connects by itself, and ⚙ Settings explains the Figma token that comments need.
- **One download for Claude Desktop.** Each release also carries `pluginos-claude-desktop.zip`: `pluginos.mcpb`, the Figma plugin folder and a short `Start here.txt`, so nobody has to find a hidden folder to import the plugin.
- **Safe writes.** Writes over 25 nodes or more than 1 page return a plan first. A named version-history checkpoint is saved before the first write in each session and before every bulk apply. Writes are journaled, and `revert` restores only values nobody changed since. Agents never move your page, selection or viewport; `execute_figma` has a `readOnly` mode.
- **62 operations (29 in 0.8).** Draw, Motion, shaders, theme overrides, library variable coverage, grid layouts, slots, annotations and spacing specs, plus `overview` and `screenshot`. An op whose Figma API is missing or not enabled for you returns `unsupported` and changes nothing.
- **FigJam, Slides and Buzz.** The plugin runs in all four editors, each with the operations that work there, including `board_to_table`, `audit_deck` and `buzz_bulk_fill`.
- **Selections work as expected.** Audits and the cleanup ops act on everything inside a selected frame, not only on the frame itself. `round_values` leaves alone what auto-layout sets.
- **Large files and long calls.** Six MCP tools with output schemas; results are capped at 48 KB with a hint when trimmed. Page scans stop at a 22 s budget and can resume. Progress and cancel reach the plugin, and `execute_figma` runs for up to 120 s.
- **Saved recipes and exported files.** `save_recipe` keeps a script you reuse as an operation, behind the same checks as `execute_figma`. Exported files, such as a motion export, are saved and returned as a path.

### Upgrading from 0.8

- Old 0.x servers and Claude Desktop extensions keep running until you remove them: update the extension and any `pluginos@0.x` pins, then run `npx pluginos doctor`.
- Update the Figma plugin once (`npx pluginos setup`, or `npx pluginos install` and import the manifest). A plugin imported from `~/.pluginos/bridge` updates itself from then on.
- The prelude's `PluginOS` is per script: a script that declares its own top-level `const` or `let PluginOS` now errors. Rename it.

### Known issues

- `analyze_overrides` counts a plain rename as an override, and its `overrideCount` can be lower than the number of fields it lists. Fix planned for 1.0.1.
- The first `execute_figma` call in a file can time out while Figma loads fonts for the first time. The script still finishes: check the file before running it again.
- `board_to_table` on stickies in nested sections (one per column) puts the table on the page and reads the stickies row by row across the columns.
- `audit_deck` always checks the whole deck; it cannot be limited to one row of slides.

## 1.0.0-beta.12 — 2026-12-15

- **Claude Desktop installs from one file, with nothing else needed.** `pluginos.mcpb` now carries the server (one bundled file, run by Claude Desktop's own Node.js) and the Figma plugin files. Before, it ran `npx` (so it needed Node.js on the computer) and never installed the plugin files, so a new user was sent to Terminal anyway. On its first start it installs the plugin files into `~/.pluginos/bridge/` and opens Finder or File Explorer on `manifest.json`, once.
- **The plugin's first screen says what to do.** Before PluginOS runs, the plugin shows "Waiting for your AI app" and checks for it every 3 seconds, so it connects by itself after you open or restart the app. Below that are two ways to install, chosen by the app you use: Claude Desktop (download one file; the link matches the plugin's own version, where it used to point at the latest stable release) or another app on your computer: one command that sets up Cursor and Claude Code, or the app's own MCP settings (with steps for ChatGPT desktop and Codex), then restart the app. It also says web apps (ChatGPT or Claude in a browser tab) can't use PluginOS. The Claude / Claude Code / Cursor picker and the `.cursorrules` step are gone.
- **⚙ Settings replaces ⚙ Setup.** While connected it shows the comments token card first, then the plugin version, then "Connect another AI app" folded. The card explains why comments need a Figma token (Figma only shares comments through its web API), what it gives you, the click path to make one, which scopes to allow, where it is stored, and that Figma tokens expire. It shows when the token was saved. Comment operations without a token, or with an expired one, point to this card.
- **Setup ends with the steps that are left, in order.** `npx pluginos setup` now ends with "Next steps": quit and reopen the app it just configured, import the plugin in Figma (drag `manifest.json` from the Finder window into Figma's file window, or ⌘⇧G and paste), run it, then ask your AI app, choosing "Always allow" when it asks to use PluginOS. The agent's "No plugin connected" guidance gives the same drag tip.

## 1.0.0-beta.11 — 2026-12-14

- **"No plugin connected" says what to do next.** The message now depends on how far setup got. With no plugin files on the computer, it says to run `npx pluginos setup` and import the plugin. With the files installed but no plugin ever connected, it gives the import steps in Figma (Plugins → Development → Import plugin from manifest…, the manifest path, the ⌘⇧G tip), and the first time only it shows the manifest in Finder or File Explorer and copies its path. Once a plugin has connected, it just says to run PluginOS Bridge. `get_status` gives the same step as its `_hint`, and the agent is told to pass it on and wait. Before, every case got one message that pointed to a Figma Community listing that is not live yet and to the wrong menu. The server remembers the first connection in `~/.pluginos/v1/first-run.json`.

## 1.0.0-beta.10 — 2026-12-14

- **`round_values` leaves auto-layout alone.** It used to round every fractional x, y, width and height, including values auto-layout sets: the x/y of an auto-layout child (setting them does nothing) and the size of anything that hugs or fills, where `resize()` pins the axis to fixed. On a live page, three stat cards that filled their row became fixed 272 px cards; widening the row then stretched only the fourth. Now it rounds x/y only outside auto-layout (or on absolute-positioned children), width and height only where the size is fixed, and never the size of auto-resizing text. Rounding one axis puts the other axis's hug or fill back. `skipped` no longer lists auto-layout children inside instances, whose x/y it would leave anyway (17 of them on the demo page). Values left to auto-layout are counted in `left_to_layout` and named in the summary, and the bulk-write plan counts only layers it will change.

## 1.0.0-beta.9 — 2026-12-14

- **The panel says when a plugin update is ready.** Connected to a server newer than the plugin (same protocol), the panel shows one line: "Update ready: close and reopen PluginOS Bridge to use <server version> (this is <plugin version>)." The daemon has already refreshed the bridge files, but Figma keeps running the loaded code until the plugin runs again; before, nothing said so. The plugin's code now reports its own version to the panel (the panel itself is served by the server), and the note compares the older of the two. The panel stays connected. No note when the plugin is the same or newer, or a version is not semver; it goes away on disconnect. A protocol mismatch still shows the update screen.

## 1.0.0-beta.8 — 2026-12-14

- **Cleanup ops work inside a selection.** `remove_hidden`, `round_values`, `rename_layers`, `populate_text` and `normalize_effects` given a selection or `node_ids` now act on the targets and every layer inside them, as the scan ops have since beta.6. Before, selecting a frame and cleaning it up changed 0 layers. `remove_hidden` removes a target only if the target itself is hidden. Inside an instance Figma refuses `remove()` and x/y: `remove_hidden` leaves those hidden layers and `round_values` leaves their x/y alone, listing them in `skipped` (before, a page-wide run threw on them); renames, `resize()`, text and effect styles there are overrides and still applied. The bulk-write plan counts the layers inside the targets, so a frame holding more than 25 changes returns a plan. Page scope and the other write ops are unchanged.

## 1.0.0-beta.7 — 2026-12-14

- **Status pill contrast.** The panel's Connected, Connecting, Running and Mismatch pills use their own colour pairs, which pass WCAG AA (4.5:1) in light and dark. Since beta.6 restored Figma's theme colours, the Connected pill showed green text on a green fill.
- **`npx pluginos setup`.** One command installs the bridge plugin files, finds Cursor, Claude Desktop and Claude Code and offers to add PluginOS to each (asks on a terminal, `--yes` writes without asking, otherwise only says what it would do). It keeps other servers and the entry's own keys (`env`, `disabled`), only ever moves a pinned version up, leaves `@latest`, `@next`, unpinned and custom entries alone, skips Claude Desktop when the PluginOS extension is installed, and for a node from nvm, volta, fnm or asdf writes the absolute `npx` plus `env.PATH` (GUI apps don't get the shell PATH). Claude Code gets the two `/plugin` commands, then reveals the manifest in Finder or Explorer and copies its path for the one-time Figma import. `pluginos --help` lists it first; `install` is unchanged.
- **The imported bridge plugin updates itself.** When the daemon starts and `~/.pluginos/bridge/` holds files from an older release, it refreshes them (never creates the folder, never downgrades, logs one line). Figma loads the new files the next time the plugin runs, so the update screen now says to close and reopen the plugin, with the install command as the fallback. The installed version is read from the files themselves (the `pluginos@x` pin in ui.html) and from `pluginos-version.json`, taking the lower one; `installBridge` writes manifest.json last with unique temp files. The update screen promises this only when the plugin is older than the server.

## 1.0.0-beta.6 — 2026-12-13

- **Audits check what is inside a selection.** Scan ops (`lint_styles`, `check_contrast`, `audit_slots`, the other 16 page-scan ops, `list_fonts` and `extract_palette`) given a selection or `node_ids` now check every node inside the targets, not only the targets themselves. Before, a selected frame reported 0 issues. Write ops, `extract_css`, `reveal` and `generate_spacing_specs` still act on exactly the given nodes. A node on another page is read after loading that page. A selection or `node_ids` never asks to confirm, however many nodes they hold; only a page scan does.
- **`lint_detached`** finds detached frames by Figma's `detachedInfo`, so a renamed detached frame is found, and reports the component it came from (`detachedFrom`, `source`). Older Figma versions fall back to matching instance names. `validate_ds_compliance` uses the same check.
- **`list_operations`.** `category: "all"` returns every op in a compact form (param types, `?` for optional) and fits the 48 KB cap; a category still gives each param's description. A new `file` argument lists the ops of another open file's editor. A cut list now says to read one category at a time.
- **New nodes stay with their source.** `clone_node` puts the copy right after the source in the same parent (before: at the top level of the current page); `clone_node` and `create_frame` take `parent_id` and refuse a `parent_id` inside an instance or a component set (`invalid_parent`, nothing created). `board_to_table` puts the table in the section that holds the stickies and grows the section to fit; `revert` shrinks it back.
- **`export_motion`** on a frame whose animation is only on child layers returns `not_animated` with how to fix it, instead of `export_failed`.
- **`list_fonts`** counts each font inside a text with mixed fonts (before: one `mixed` entry with no styles).
- **`buzz_bulk_fill`** names its copies `<template> · <row number>`.
- **Panel theme.** The panel keeps Figma's light or dark theme after the bootloader loads the UI (before: always light).
- **`revert`** restores the size of a section (sections have no `resize`).
- **After upgrading, re-run the bridge plugin** in each open file so its new code loads; the panel theme fix needs this server version too.

## 1.0.0-beta.5 — 2026-12-13

- **New surfaces (27 ops, 35 → 62).** Draw: `audit_strokes`, `audit_effects`, `apply_stroke_style`, `normalize_effects`, `create_repeat`, `apply_pattern`, `create_text_path`. Motion: `audit_motion`, `lint_motion`, `apply_animation_style`, `create_stagger`, `set_keyframes`, `export_motion`. Shaders: `list_shaders`, `apply_shader`, `audit_shader_usage`. Variables: `audit_theme_overrides`, `library_variable_coverage`. Grid and slots: `audit_grid_layouts`, `convert_to_grid`, `audit_slots`, `fill_slot`. Docs: `export_annotations`, `generate_spacing_specs`. An op whose API is missing or gated (Motion, shaders, Enterprise collections) returns `unsupported` with a `_hint` instead of throwing. Page-scan ops with a budget: 10 → 19.
- **FigJam, Slides and Buzz.** The bridge plugin manifest now lists `editorType` `figma`, `figjam`, `slides`, `buzz`. Ops declare their editors; `list_operations` hides the rest and `run_operation` returns `unsupported_editor`. New: `board_to_table` (FigJam), `audit_deck` (Slides), `buzz_bulk_fill` (Buzz); `overview`, `set_text`, `rename_layers`, `delete_node`, `screenshot`, comments, `reveal`, `checkpoint`, `revert` and `journal` work in all four.
- **Saved recipes.** `save_recipe`, `list_recipes` and `delete_recipe` keep reusable code in the daemon's state directory; run one with `run_operation({ name, params })` (category `custom`). Built-in names, path characters and lint errors are rejected; params reach the code as JSON data.
- **Exported files.** An op result can carry `_file`; the daemon writes it under its exports directory and returns `file: { path, bytes, mimeType }` (used by `export_motion`).
- **Typings.** `@figma/plugin-typings` 1.143.0.
- **Journal fixes.** Mixed corner radius and stroke weights revert correctly, writes the journal cannot capture are reported as `notJournaled`, and grid and effect-style writes restore in a safe order (grid counts are not restored on a frame that was not a grid). `layoutWrap` is now journaled, so reverting a write that dropped an auto-layout's WRAP (in an op or `execute_figma`) restores it.
- **`revert` never undoes by surprise.** When one of the last N journal entries is too large to revert, `revert` (default `last: 1`) now changes nothing and returns `entry_not_revertable`, naming the checkpoint to restore. Previously it skipped that entry and undid an older one. Pass `entry: <id>` to undo an older write on purpose.
- **After upgrading, update the bridge plugin** (re-run `npx pluginos install` or re-import the plugin): the new manifest adds FigJam, Slides and Buzz and the new ops.

## 1.0.0-beta.4 — 2026-12-11

- **Tool surface.** Tools are registered with output schemas, annotations and the real package version. Every tool result is capped at 48 KB with a truncation `_hint`. `list_operations` is categories-first (`category: "all"` lists everything). Server instructions travel in the MCP initialize result, including a rule to run `overview` on an unfamiliar file; the Claude Code skill is slimmer.
- **Progress and cancel.** New `PROGRESS` / `CANCEL` messages between daemon and plugin. The call timeout is now a 60 s idle timeout that each progress message resets; cancelling in the agent reaches the plugin. Progress notifications reach the client only when it sent a `progressToken`.
- **`execute_figma`** timeout max raised from 30 s to 120 s; scripts can call `PluginOS.progress(done, total, message)`, bound per script. `PluginOS.allPages()` / `pageByName()` added; an unloaded page raises `PLUGINOS_PAGE_NOT_LOADED` (original Figma text kept).
- **The prelude's `PluginOS` is now per script**, so a user script that declares its own top-level `const` or `let PluginOS` now errors; rename that variable.
- **Partial scans.** The 10 page-scan ops stop at a 22 s budget (checked every 2000 nodes) and return `partial` and `next_offset`; pass `start` to resume.
- **New ops:** `overview` (map a file) and `screenshot` (PNG as MCP image content, max side 800 px default). Ops count 33 → 35.
- **Panel follows Figma's theme.**
- **`doctor`** treats `pluginos@next` as the beta channel and compares beta pins correctly.
- **After upgrading, update the bridge plugin** (re-run `npx pluginos install` or re-import the plugin) to get progress, cancel and the new ops.

## 1.0.0-beta.3 — 2026-12-11

- **Safe writes.** Writes over 25 nodes or more than 1 page return a plan and `plan_id`; `run_operation({ plan_id })` applies it (`PLAN_STALE` / `PLAN_EXPIRED` / `PLAN_NOT_FOUND`). A version-history checkpoint `PluginOS · <label> · <op>` is saved once per session per file before the first write, and before every bulk apply (`PLUGINOS_CHECKPOINTS=off` disables the automatic ones).
- **Focus guard.** `execute_figma` no longer changes the user's page, selection or viewport (`PLUGINOS_FOCUS_GUARD`); new `reveal` op for when the user asks to see something (`REVEAL_NOT_ACTIVE_FILE` outside the active file). `execute_figma` gains `readOnly: true` (`PLUGINOS_READ_ONLY`).
- **Journal and revert.** Writes are journaled best-effort in the file (`journal_entry`, `_hint`, `_note`, `journal_error` come back beside `result`). New `journal`, `revert` and `checkpoint` ops; revert restores only values nobody changed since.
- **Per-file write queue** with an "Also edited by …" note; reads are never blocked. Panel rows show sessions and the last edit.
- **After upgrading, update the bridge plugin** (re-run `npx pluginos install` or re-import the plugin). The plugin now advertises `features: ["safe-writes"]` in its status; against an older plugin the server refuses `readOnly: true` (`PLUGINOS_READ_ONLY unavailable: update the PluginOS bridge plugin …`) instead of running the code with writes on, and `get_status` lists such files under `pluginUpdateNeeded`. A write waits at most 8 s for its checkpoint, then goes ahead with "no checkpoint".
- **`delete_node` no longer deletes pages or the document**; it returns them in `refused` with a `_hint`, because `revert` cannot bring a page back.
- **Recent activity works.** The panel's log was never filled because the server never sent `OP_START` / `OP_END`; it now does, to the target file only, without params or code.
- **Panel rows.** Only sessions that target the open file get a row; the rest fold into "N other agent sessions connected" (click to expand), identical rows collapse to "×2". Clients show readable names (Claude Code, Cowork, Cursor, Windsurf, Codex, VS Code, Cline, Zed, Goose).
- **Upgrade screens work on every OS.** The legacy upgrade page, the plugin's update view and `pluginos install` show the real manifest path for your machine, copy buttons, a ⌘⇧G tip on macOS, an "already imported? just run it again" note, and a "Copy prompt for your AI agent" button.
- **`execute_figma` timeout text** now says the script may still be running and that changes it makes from now on are not journaled. Moving a node between nodes created in the same call no longer triggers a false "not journaled" hint.
- Docs: README, INSTALL ("Undo agent changes"), skill and ops reference updated; ops count 29 → 33.

## 1.0.0-beta.1 — 2026-12-09

- **One shared server for every session.** One daemon per machine, decided by binding control port 127.0.0.1:9499 (`PLUGINOS_CONTROL_PORT` override). Plugin ports 9500-9510; state in `~/.pluginos/v1/`. The pid/lock singleton is gone.
- **Sessions share across 1.x versions** by protocol number, not package version. A newer 1.x takes over at an idle moment, draining in-flight calls, without dropping any session.
- **Per-session file targets.** Pick a file by name with `list_files {use: "<name>"}` or the `file` argument on `run_operation` / `execute_figma`. No Figma URLs needed. A session never writes to another session's file unless it names that file: it writes only to the file it chose, or to the only open file when no other session targets it. A target that is reconnecting is waited for, never swapped, and if a different file turns up under the target's id (a duplicated file) writes stop until it is chosen again. With several files open and no target, writes ask (elicitation) or error, and reads use the most recently active file with a note. `execute_figma` and every `run_operation` op that can change the file (any op not known to be read-only) count as writes.
- **Stable file ids**, duplicate-file restamping, heartbeat and presence; files keep working in background Figma tabs. The bridge plugin discovers the daemon by protocol and localhost.
- **Hardening:** `/agent` on the control port refuses any browser `Origin`, and the control port sends no CORS headers. Shutting the daemon down no longer waits on plugin sockets that never registered a file.
- **`npx pluginos doctor`** explains stale pins, extensions and legacy servers; `--fix` repairs after a y/n per item (terminal only). `get_status` explains legacy servers when no file is connected.
- **Claude Code plugin `.mcp.json` is now pinned** to `pluginos@<version>` and kept in lockstep with the package version (`bump-lockstep` and `check-version-lockstep` cover it). Root `typecheck` now includes the bridge plugin. `@modelcontextprotocol/sdk` floor raised to `^1.32.1`.
- **Migration:** old 0.x servers and Claude Desktop extensions keep running until removed. Update the extension (`pluginos.dxt`) and any config pins to 1.x, then run `npx pluginos doctor`.

## 0.8.1 — 2026-10-14

- **Dependency security lift (#63):** `@modelcontextprotocol/sdk` 1.29.0 → 1.32.1 (GHSA-6qxp-vccf-f47h), `proxy-addr` 2.0.7 → 2.0.8 (GHSA-jqcg-44mw-7w3h), `fast-uri` → 3.1.8, `hono` → 4.13.13, `ip-address` → 10.7.4, `qs` → 6.16.0. `npm audit --audit-level=high --omit=dev` is clean again on `main`.
- Dev dependencies: `adm-zip` 0.6.1, `browserslist` 4.29.3, `baseline-browser-mapping` 2.11.28.
- No behaviour or protocol changes. 0.8.0 plugins and servers interoperate with 0.8.1.

## 0.8.0 — 2026-07-17

- **Multi-session daemon (B1):** concurrent `pluginos` sessions now share one daemon instead of racing to bind a port and reaping each other. Every `pluginos` process starts as a stdio session layer; the first one to start hosts the daemon role (bridge + HTTP + `/agent`), and later sessions attach to it over a WebSocket `/agent` endpoint instead of killing the running server.
- `get_status` now reports `attachedAgents`, the count of sessions currently sharing the daemon.
- If the daemon-hosting session exits or crashes, a surviving attached session is promoted to host via the existing singleton lock — no manual restart needed.
- Added `PLUGINOS_PORT_RANGE` env var to control the port range used by the daemon and its test suites. This is a dev/test isolation knob, not a general deployment option: the Figma plugin and bootloader only scan ports 9500-9510, so a daemon started on a range outside that window is undiscoverable by the plugin.
- **Bridge plugin: reconnect never gives up.** The plugin's WebSocket reconnect loop no longer stops after 30 seconds of failed attempts. After the initial `[1s, 3s, 5s, 10s]` backoff window (~30s), it falls back to a quiet 15-second slow poll that continues indefinitely. The version-mismatch UI now stays sticky (visible) while this polling continues in the background, instead of disappearing after the old giveup timeout.

Note: 0.7 → 0.8 is a breaking bump under the 0.x versioning convention. Plugins on 0.7 will show the version-mismatch UI against a 0.8 server — update the Figma bridge plugin together with the MCP server. Mixed `pluginos` versions running on one machine still take over from each other rather than sharing: a session on an incompatible version reaps a running daemon, killing its host session, while equal versions share as described above. Version-skew handover (attach across compatible versions without reaping) lands in B2.
