# PluginOS 1.0.0

<!-- Draft for the GitHub release. Re-check every claim against CHANGELOG.md at the 1.0.0 tag. -->

PluginOS lets an AI agent work in your Figma files through one local MCP server and the PluginOS Bridge plugin. No account, no telemetry.

## Highlights

### One shared server (multi-session)

- One server per machine serves every agent session: Claude Code, Claude Desktop, Cursor.
- Each session targets its own file by name (`list_files {use: "<name>"}` or the `file` argument). A session never writes to another session's file unless it names it.
- A newer 1.x takes over at an idle moment without dropping sessions.
- `npx pluginos doctor` finds stale pins, old extensions and legacy servers; `--fix` repairs them.

### Safe writes and revert

- Writes over 25 nodes or more than 1 page return a plan first; nothing changes until the agent applies it with `plan_id`.
- A named version-history checkpoint is saved before the first write per session and before every bulk apply.
- Writes are journaled; `revert` restores only values nobody changed since.
- Agents do not move your page, selection or viewport. `execute_figma` has a `readOnly` mode.

### MCP surface and large files

- Six tools, with output schemas and annotations. Results are capped at 48 KB with a hint when trimmed.
- `list_operations` is categories-first. Server instructions travel with the connection.
- Progress and cancel reach the plugin. Page scans stop at a 22 s budget and return `next_offset` so you can resume.
- New `overview` (map a file) and `screenshot` (PNG image) operations.

### New surfaces, editors and recipes

<!-- Filled from CHANGELOG ## Unreleased (Plan 4). Re-check against CHANGELOG at the 1.0.0 tag. -->

- 62 operations, up from 29 in 0.8.1 (27 of them new in this part). Draw: stroke and effect audits, stroke presets and brushes, effect clean-up, repeats, patterns, text on a path. Motion: audit and lint animations, apply animation styles, staggers, keyframes, export a top-level frame to MP4, WEBM or GIF. Shaders, theme overrides and library variable coverage. Grid layouts and slots. Annotation export and spacing specs.
- An operation whose Figma API is missing or not enabled for you (Motion, shaders, Enterprise collections) returns `unsupported` with a hint, and changes nothing.
- FigJam, Slides and Buzz: the plugin runs in all four editors. Each editor lists only the operations that work there, and adds its own: `board_to_table` (FigJam), `audit_deck` (Slides), `buzz_bulk_fill` (Buzz).
- Saved recipes: `save_recipe` keeps a script you reuse in the server's state folder; run it like an operation. Recipes go through the same safety checks as `execute_figma`.
- Exported files (such as a motion export) are saved in the server's exports folder and returned as a file path.
- `revert` changes nothing when one of the last N writes is too large to undo, and names the checkpoint to restore instead.

### Compared with Figma's MCP server

Measured on the same test files ([method and raw data](https://github.com/LSDimi/pluginos/blob/main/docs/testing/benchmarks.md#comparing-with-the-official-figma-mcp-server)):

- Whole-page check for hard-coded styles: 1 call, 75 ms, ~6,300 tokens with PluginOS; 157 calls, 56 s, ~106,000 tokens with Figma's MCP server.
- Animations on a page: 1 call, 30 ms, ~500 tokens; against 92 calls, 26 s, ~22,000 tokens.
- Slides and Buzz work with PluginOS; Figma's MCP server does not support them. Figma's server is better at turning one frame into React code.

### Fixes from the live test suite (beta.6 and later)

- Audits check everything inside a selection, `lint_detached` uses Figma's `detachedInfo`, new nodes stay next to their source, and the panel follows Figma's light or dark theme with readable status pills.

## Install

Marketplace links go here when each listing is live. <!-- LAUNCH: replace with the live links -->

- Claude Code: `/plugin marketplace add LSDimi/pluginos`, then `/plugin install pluginos`
- Claude Desktop: download `pluginos-claude-desktop.zip` from this release. It holds `pluginos.mcpb` (double-click it and choose Install), the Figma plugin and a `Start here.txt`. `pluginos.mcpb` and `pluginos.dxt` (the same file under the old name) are also attached on their own.
- Cursor: Cursor marketplace (coming soon), or `npx pluginos setup`
- ChatGPT desktop and Codex: add `npx -y pluginos@latest` as a STDIO server in their MCP settings
- MCP Registry: `io.github.LSDimi/pluginos`
- Figma plugin: Figma Community (in review), or import the `manifest.json` from the Claude Desktop zip or from `npx pluginos setup`

Full steps: [INSTALL.md](https://github.com/LSDimi/pluginos/blob/main/INSTALL.md).

## Upgrade notes (from 0.x)

- Old 0.x servers and Claude Desktop extensions keep running until you remove them. Update the extension and any `pluginos@0.x` pins.
- Update the Figma plugin. A 0.x plugin shows "PluginOS 1.0 needs the updated Figma plugin".
- Run `npx pluginos doctor`.
- The prelude's `PluginOS` is per script: a script that declares its own top-level `const` or `let PluginOS` now errors. Rename it.

## Links

- [INSTALL.md](https://github.com/LSDimi/pluginos/blob/main/INSTALL.md)
- [CHANGELOG.md](https://github.com/LSDimi/pluginos/blob/main/CHANGELOG.md)
- [PRIVACY.md](https://github.com/LSDimi/pluginos/blob/main/PRIVACY.md)
- Support: [GitHub Issues](https://github.com/LSDimi/pluginos/issues)
