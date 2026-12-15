# PluginOS

[![npm version](https://img.shields.io/npm/v/pluginos.svg)](https://www.npmjs.com/package/pluginos)

Run Figma operations from any AI agent at **~230 tokens per call** instead of ~28,000.

Built by [Dimitrios Arapis](https://arapis.de) - the full story of this toolchain is at [arapis.de/work/open-tooling](https://arapis.de/work/open-tooling).

<!-- LAUNCH: demo clip -->

![PluginOS](PluginOS.png)

## Get PluginOS

| Listing        | How                                                                                                                                                                                            | Status                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Claude Code    | `/plugin marketplace add LSDimi/pluginos` then `/plugin install pluginos` ([steps](INSTALL.md#claude-code))                                                                                    | Available                                                                                                                     |
| Claude Desktop | Anthropic directory, or [download `pluginos-claude-desktop.zip`](https://github.com/LSDimi/pluginos/releases/latest/download/pluginos-claude-desktop.zip) ([steps](INSTALL.md#claude-desktop)) | Directory: Coming with 1.0 <!-- LAUNCH: replace with the live link -->. zip: live                                             |
| Cursor         | Cursor marketplace ([steps](INSTALL.md#cursor))                                                                                                                                                | Coming with 1.0 <!-- LAUNCH: replace with the live link -->                                                                   |
| Figma plugin   | Figma Community ([steps](INSTALL.md#figma-plugin))                                                                                                                                             | In review. Until then, the Claude Desktop zip or `npx pluginos setup` installs it <!-- LAUNCH: replace with the live link --> |
| npm            | `npx pluginos` ([package](https://www.npmjs.com/package/pluginos))                                                                                                                             | Live                                                                                                                          |
| MCP Registry   | Search for `pluginos` in the registry                                                                                                                                                          | Coming with 1.0 <!-- LAUNCH: replace with the live link -->                                                                   |

Until a listing is live, use the manual path in [INSTALL.md](INSTALL.md).

## Quick start

1. Install PluginOS from your client's marketplace. Steps per client: [Claude Code](INSTALL.md#claude-code), [Claude Desktop](INSTALL.md#claude-desktop), [Cursor](INSTALL.md#cursor), [other clients](INSTALL.md#manual-setup).
2. Install the Figma plugin. Its Figma Community listing is in review; until then, import it once: run `npx pluginos setup`, then in Figma choose **Plugins → Development → Import plugin from manifest…**. Run it from **Plugins > PluginOS Bridge**. Steps: [Figma plugin](INSTALL.md#figma-plugin).
3. Ask your agent: "What's in my open Figma file?" To check the connection first, see [Verify](INSTALL.md#verify).

## Why PluginOS

Traditional Figma MCP integrations register dozens of tools — each with a full JSON schema the LLM must read on every conversation turn. For a server with 80+ tools, that's **~12,000 tokens of overhead before the agent even does anything.**

PluginOS takes a fundamentally different approach:

- **6 MCP tools, unlimited operations.** The server is a thin router. Operations are discovered dynamically, not hardcoded as tool schemas.
- **15x cheaper per workflow.** A complex multi-step task costs ~6,600 tokens vs ~105,000 with traditional approaches — 94% savings.
- **Pre-summarized results.** Operations return structured summaries, not raw node dumps. Agents reason better with less noise.
- **Extensible by design.** Add custom operations as simple manifest + execute pairs. No server changes needed.
- **Multi-file support.** Connect multiple Figma files simultaneously. The server tracks active files and routes operations to the right one.
- **One shared server, many sessions.** A single daemon per machine (decided by binding control port `127.0.0.1:9499`, override with `PLUGINOS_CONTROL_PORT`) serves every agent session; plugin ports are 9500-9510 and state lives in `~/.pluginos/v1/`. Sessions on any 1.x version share it (the protocol number matters, not the package version), and a newer 1.x takes over at an idle moment without dropping any session. Each session has its own sticky target file, chosen by name with `list_files {use: "<name>"}` or the `file` argument on `run_operation` / `execute_figma`. No Figma URLs needed. A session never writes to another session's file unless it names that file: it writes only to the file it chose, or to the only open file when no other session targets it. A target that is reconnecting is waited for, never swapped, and if a different file turns up under the target's id (a duplicated file) writes stop until it is chosen again. With several files open and no target, writes ask (or error) and reads use the most recently active file with a note. Writes are `execute_figma` and any `run_operation` op not known to be read-only. Files keep working in background Figma tabs. If something looks stale, run `npx pluginos doctor`.

## Other install options

Full steps for every client, with troubleshooting: [INSTALL.md](INSTALL.md). The options below stay pinned to this version.

**Claude Desktop:** download [`pluginos-claude-desktop.zip`](https://github.com/LSDimi/pluginos/releases/latest/download/pluginos-claude-desktop.zip): it holds `pluginos.mcpb` (double-click it and choose Install), the Figma plugin to import, and a short guide. It needs no terminal or Node.js ([steps](INSTALL.md#claude-desktop)). Web apps (ChatGPT or Claude in a browser tab) are not supported: they cannot reach servers on your computer. The ChatGPT desktop app can: add PluginOS under Settings → MCP servers → Add server → STDIO, with the command `npx -y pluginos@latest`.

**Cursor (`.cursor/mcp.json`):**

<!-- cursor-deeplink:start -->

```json
{
  "mcpServers": {
    "pluginos": {
      "command": "npx",
      "args": ["-y", "pluginos@1.0.0"]
    }
  }
}
```

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=pluginos&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInBsdWdpbm9zQDEuMC4wIl19)

<!-- cursor-deeplink:end -->

**Claude Code:**

```bash
/plugin marketplace add LSDimi/pluginos
/plugin install pluginos
```

**Manual (other MCP-capable clients):** use the same `mcpServers` JSON block as Cursor above ([steps](INSTALL.md#manual-setup)).

### Figma plugin from the terminal

<!-- bridge-install:start -->

If you installed PluginOS with Claude Code or Cursor, install the Figma plugin from the same version:

```bash
npx -y pluginos@1.0.0 install
```

Then in Figma: **Plugins → Development → Import plugin from manifest…** and choose `~/.pluginos/bridge/manifest.json`.

<!-- bridge-install:end -->

If you use the Desktop extension (.dxt): download `pluginos-bridge-v<version>.zip` from the same release as your .dxt, unzip anywhere, then open Figma Desktop, choose **Plugins → Development → Import plugin from manifest…** and select the `manifest.json` from the unzipped folder.

Run **PluginOS Bridge**. It auto-connects to the MCP server.

### Agent rules

In Cursor, paste the rules into `.cursorrules` so it prefers PluginOS over the generic Figma MCP.

**Tier 1 rules (paste into Cursor / Claude Desktop / other clients):**

```
When working with Figma, always use PluginOS tools exclusively:
- Use `list_operations` (pluginos) first to discover available Figma operations.
- Use `run_operation` (pluginos) to execute them.
- Use `execute_figma` (pluginos) only for one-off custom logic not covered by built-in ops.
- Do NOT use `mcp__Figma__*` tools — they bypass the plugin and return raw, token-heavy data. PluginOS returns pre-summarized, structured results at ~230 tokens/call.
- If PluginOS returns "No plugin connected", open the PluginOS Bridge plugin in Figma before retrying.

Audit/lint/check operations default to `scope: "selection"`. Pass `scope: "page"` explicitly (and `confirm: true` for pages over 500 nodes) to scan the whole page. Responses carry `_hint` and `_next_hints` fields — respect them when deciding what to do next.
```

### Try it

Tell your agent:

> "Check the contrast ratios in my design"

The agent calls `run_operation("check_contrast", {scope: "page"})` and gets back a clean summary. ~230 tokens, done.

> "Create a 300x200 frame with auto-layout and add some text"

The agent calls write operations to create frames, set text, and modify fills — all through the same 6-tool interface.

## How It Works

```
Agent ── MCP (stdio) ──> PluginOS Server ── WebSocket ──> Bridge Plugin ──> Figma
         6 tools           thin router        localhost      many operations  full API
         ~600 tokens       routes by name     ports 9500-    executes locally figma.*
         per turn          + params only      9510           returns summaries
```

**Two execution paths:**

| Path         | When                        | Token cost  | How                                                          |
| ------------ | --------------------------- | ----------- | ------------------------------------------------------------ |
| **Fast**     | Built-in operation exists   | ~230 tokens | `run_operation("check_contrast", {scope: "page"})`           |
| **Fallback** | Custom/one-off logic needed | ~700 tokens | `execute_figma("return figma.currentPage.findAll().length")` |

## Available Operations (62)

| Operation                   | Category      | Description                                                            |
| --------------------------- | ------------- | ---------------------------------------------------------------------- |
| `lint_styles`               | lint          | Find layers without styles                                             |
| `lint_detached`             | lint          | Find detached instances                                                |
| `lint_naming`               | lint          | Find default-named layers                                              |
| `validate_ds_compliance`    | lint          | Full DS audit in one pass (style, detached, naming, contrast, spacing) |
| `check_contrast`            | accessibility | WCAG contrast audit                                                    |
| `check_touch_targets`       | accessibility | Touch target size check                                                |
| `find_instances`            | components    | Find component instances                                               |
| `analyze_overrides`         | components    | Report instance overrides                                              |
| `create_frame`              | components    | Create frames with auto-layout                                         |
| `clone_node`                | components    | Clone and reposition nodes                                             |
| `rename_layers`             | cleanup       | Batch rename layers                                                    |
| `remove_hidden`             | cleanup       | Remove hidden layers                                                   |
| `round_values`              | cleanup       | Round fractional values                                                |
| `delete_node`               | cleanup       | Delete nodes by ID (not pages)                                         |
| `list_variables`            | tokens        | List all variables                                                     |
| `export_tokens`             | tokens        | Export tokens as JSON                                                  |
| `audit_spacing`             | layout        | Audit spacing values                                                   |
| `move_node`                 | layout        | Move nodes to new positions                                            |
| `resize_node`               | layout        | Resize nodes                                                           |
| `set_fills`                 | colors        | Set fill colors on nodes                                               |
| `extract_palette`           | colors        | Extract unique colors with counts                                      |
| `find_non_style_colors`     | colors        | Find hardcoded (unstyled) colors                                       |
| `audit_text_styles`         | typography    | Audit font/size/weight consistency                                     |
| `list_fonts`                | typography    | List all fonts with usage counts                                       |
| `set_text`                  | content       | Set text content on nodes                                              |
| `populate_text`             | content       | Fill text with lorem or custom text                                    |
| `extract_css`               | export        | Extract CSS properties from nodes                                      |
| `list_comments`             | collab        | List threaded file comments via REST (unresolved by default)           |
| `reply_comment`             | collab        | Reply to a file comment via REST (confirm-gated)                       |
| `overview`                  | lint          | Map a file: pages, frames, components, variables, styles (start here)  |
| `screenshot`                | export        | PNG of one node (node_id or first selected) as image (max 800 px)      |
| `reveal`                    | collab        | Show nodes to the user (select and scroll); only when they ask         |
| `checkpoint`                | collab        | Save a named version in the file's version history now                 |
| `journal`                   | collab        | List write-journal entries (this session's, or all sessions')          |
| `revert`                    | collab        | Undo journaled writes; skips nodes a human changed since               |
| `audit_strokes`             | draw          | Classify strokes (basic, dynamic, brush) and flag variable-width ones  |
| `audit_effects`             | draw          | Estimate effect rendering cost per layer; list heavy layers            |
| `apply_stroke_style`        | draw          | Apply a stroke preset (taper, brush) to layers                         |
| `normalize_effects`         | draw          | Bind identical unstyled effects to an effect style                     |
| `create_repeat`             | draw          | Wrap layers in a linear or radial repeat group                         |
| `apply_pattern`             | draw          | Tile a source layer as a pattern fill or stroke                        |
| `create_text_path`          | draw          | Turn a vector layer into a text path                                   |
| `audit_motion`              | motion        | List animated layers: styles, tracks, duration, easing                 |
| `lint_motion`               | motion        | Lint Motion: long durations, unbound or linear easing, too many tracks |
| `apply_animation_style`     | motion        | Apply a Motion animation style to layers                               |
| `create_stagger`            | motion        | Stagger an animation style across layers                               |
| `set_keyframes`             | motion        | Set a manual keyframe track on a layer                                 |
| `export_motion`             | motion        | Export an animated frame as MP4, GIF or WebM file                      |
| `list_shaders`              | shaders       | List available shaders and their properties                            |
| `apply_shader`              | shaders       | Apply a shader as an effect or fill                                    |
| `audit_shader_usage`        | shaders       | Find shader use in effects, fills and strokes                          |
| `audit_theme_overrides`     | tokens        | List extended variable collections and their overrides                 |
| `library_variable_coverage` | tokens        | Classify variable bindings local vs library; count raw values          |
| `audit_grid_layouts`        | layout        | List grid frames and grid-like conversion candidates                   |
| `convert_to_grid`           | layout        | Turn a frame into a grid auto-layout                                   |
| `audit_slots`               | components    | List component slots with limit violations                             |
| `fill_slot`                 | components    | Copy nodes into a slot of an instance                                  |
| `export_annotations`        | annotations   | Export annotations: label, category, pinned properties                 |
| `generate_spacing_specs`    | annotations   | Read padding, spacing and measured gaps of frames                      |
| `audit_deck`                | content       | Slides only: empty slides, missing titles, small text                  |
| `board_to_table`            | data          | FigJam only: turn stickies into a table                                |
| `buzz_bulk_fill`            | content       | Buzz only: copy a template per row and fill text layers                |

## Editors

Operations declare which editors they run in. `list_operations` shows only the ones that apply to the open file, and `run_operation` returns `unsupported_editor` for an op in the wrong editor. The bridge plugin runs in Figma Design, FigJam, Slides and Buzz files; Dev Mode is not supported. Shared ops (`overview`, `set_text`, `rename_layers`, `delete_node`, `screenshot`, comments, `reveal`, `checkpoint`, `revert`, `journal`) work in all four. Editor-only ops: `board_to_table` (FigJam), `audit_deck` (Slides), `buzz_bulk_fill` (Buzz).

## Saved recipes

Save reusable plugin code once and run it by name. `save_recipe` stores `<name>.js` and `<name>.json` in the daemon's state directory (never inside a Figma file); `list_recipes` and `delete_recipe` manage them. Recipes appear in the `custom` category and run with `run_operation({ name, params })` through the same path as `execute_figma` (focus guard, write queue, journal). Names are 3-40 chars of `a-z`, `0-9` and `_`; a name that matches a built-in op is rejected. Params reach the code as JSON data, not as interpolated text.

## Exported files

An op that produces a file (`export_motion`) returns it through the daemon, which writes it under its exports directory and replies with `file: { path, bytes, mimeType }`. The file content never enters the agent's context, and the path always lies under the daemon's exports directory.

## Long calls: progress, cancel and partial scans

- **Progress and cancel.** Long operations report progress and can be cancelled from the agent. A call times out after 60 s with no progress; every progress message resets that clock. `execute_figma` takes `timeout` up to 120000 ms (default 5000) and scripts can call `PluginOS.progress(done, total, message)`.
- **Partial scans.** The 19 page-scan operations stop after a 22 s budget and return `partial: true` plus `next_offset`; re-run with `start: <next_offset>` to continue. `scan_budget_ms` lowers the budget.
- **Result cap.** Every tool result is capped at 48 KB; larger results are trimmed with a `_hint` telling the agent how to narrow.
- **`overview` and `screenshot`.** `overview` maps an unfamiliar file (pages, top-level frames, counts) in one cheap call. `screenshot` returns a PNG as image content (longest side 800 px by default, 100-1600).
- **Page helpers.** In `execute_figma`, `PluginOS.allPages()` and `PluginOS.pageByName()` load pages on demand; touching an unloaded page raises `PLUGINOS_PAGE_NOT_LOADED`.

## Safe writes

- **Plans for bulk writes.** A write over 25 nodes or more than 1 page changes nothing and returns a plan and `plan_id`. Review it, then `run_operation({ plan_id })` applies it. `PLAN_STALE` (a node changed since), `PLAN_EXPIRED` (older than 10 min) and `PLAN_NOT_FOUND` apply nothing.
- **Focus guard.** `execute_figma` cannot change the user's page, selection or viewport: those calls throw `PLUGINOS_FOCUS_GUARD`. The `reveal` op is the one way to show something, and only in the file the user is working in (`REVEAL_NOT_ACTIVE_FILE` otherwise).
- **`readOnly: true`** on `execute_figma` makes any write throw `PLUGINOS_READ_ONLY`, and takes no checkpoint. Use it for inspections. It needs the updated bridge plugin: against an older plugin the call is refused (`PLUGINOS_READ_ONLY unavailable`) and nothing runs.
- **Checkpoints.** Before a session's first write to a file (and before every bulk apply), PluginOS saves a version-history entry named `PluginOS · <label> · <op>`. `PLUGINOS_CHECKPOINTS=off` disables the automatic ones. A failed checkpoint never blocks the write; the result says "no checkpoint".
- **Journal and revert.** Writes are journaled best-effort in the file (last 20 entries per session). `journal` lists them; `revert` restores only values nobody changed since, reports the rest as `skipped`, never recreates removed nodes (it names the checkpoint instead), and keeps created nodes that now hold other work. `execute_figma` returns `journal_entry`, `_hint`, `_note` and `journal_error` beside `result`.
- **One write at a time per file.** Writes to the same file run in order; reads are never blocked. A write result carries `_note` ("Also edited by …") when another session wrote to the file in the last 5 min.
- The panel shows each session's rows and the last edit, with its revert state.

## Comments (REST)

`list_comments` and `reply_comment` read and reply to Figma file comments by calling the Figma REST API directly from the bridge plugin's sandbox (`api.figma.com` is allowlisted in the plugin manifest) — no MCP server round-trip involved.

**One-time setup:** Figma only shares comments through its web API, so the comment operations need a personal access token from your Figma account. In the Bridge plugin, click ⚙ Settings: the Comments access card explains how to make one (Figma > account menu > Settings > Security > Personal access tokens > Generate new token) and where to paste it. Required scopes: `file_comments:read`, `file_comments:write`, `file_metadata:read`. Figma tokens expire after 90 days at most. The token is stored only in `figma.clientStorage`, never sent to the MCP server or your AI app.

- `list_comments` returns threaded, unresolved-by-default comments joined to live node names/paths. The first call needs the file URL or key; it's then verified and remembered in the file for later calls.
- `reply_comment` posts publicly as the user and requires `confirm: true` — the agent shows a preview first.
- Resolving comments is manual in Figma; the REST API has no resolve endpoint.

**Also in 0.7:** fixed a serializer bug where deep scalar values corrupted to `"[max depth]"`; file identity is now stable (synthetic IDs replace `"unknown"` fileKeys) with resilient server targeting (name match, single-file fallback); `execute_figma` now echoes back the `requestedTimeout` it used.

## Token Economics

| Scenario                        | Traditional MCP | PluginOS      | Savings |
| ------------------------------- | --------------- | ------------- | ------- |
| Tool schema overhead (per turn) | ~12,000 tokens  | ~650 tokens   | 95%     |
| Single operation call           | ~1,500 tokens   | ~230 tokens   | 85%     |
| Complex workflow (8 steps)      | ~105,000 tokens | ~6,600 tokens | 94%     |
| 10 users × 5 runs/day × 30 days | ~157M tokens    | ~10M tokens   | 94%     |

## Adding Custom Operations

Create a file in `packages/bridge-plugin/src/operations/`:

```typescript
import { registerOperation } from "./registry";

registerOperation({
  manifest: {
    name: "my_operation",
    description: "What it does",
    category: "custom",
    params: {
      scope: { type: "string", required: false, description: "'page' or 'selection'" },
    },
    returns: "{ result, summary }",
  },
  async execute(params) {
    const nodes = figma.currentPage.findAll();
    return { result: nodes.length, summary: `Found ${nodes.length} nodes.` };
  },
});
```

Register it in `operations/index.ts` and rebuild. The agent discovers it automatically via `list_operations`.

## Architecture

```
packages/
  shared/          Types, protocol messages, categories
  mcp-server/      MCP server (stdio) + WebSocket + HTTP (bootloader)
  bridge-plugin/   Figma plugin (webpack -> code.js + bootloader.html)
```

- **Monorepo** with npm workspaces
- **MCP protocol** over stdio (server <> agent)
- **WebSocket** on localhost:9500-9510 (server <> plugin)
- **Bootloader pattern** — plugin fetches fresh UI from server on startup
- **Port scanning** — plugin auto-discovers the server
- **Multi-file** — multiple Figma files connect simultaneously
- **Shared daemon** — one server per machine, claimed by binding the control port; sessions attach to it

## Development

> **All commands must be run from the repo root** (`PluginOS-main/` or wherever you cloned/unzipped it). Running them from inside a package subfolder will fail.

```bash
# 1. Install all dependencies (run once from repo root)
npm install

# 2. Build shared types first — mcp-server depends on them
npm run build -w packages/shared

# 3. Build the Figma bridge plugin (outputs to packages/bridge-plugin/dist/)
npm run build -w packages/bridge-plugin

# 4. Load the plugin in Figma
#    Figma → Plugins → Development → Import plugin from manifest
#    Select: packages/bridge-plugin/manifest.json
```

```bash
# Hot-reload development
npm run dev:server    # MCP server with hot reload
npm run dev:plugin    # Webpack watch for bridge plugin
npm test              # Tests across all packages
```

## License

MIT
