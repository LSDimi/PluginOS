# PluginOS 1.0 — design

Status: approved by Dimi 2026-12-09 · written 2026-12-08 · branch `feat/v1.0`
Inputs: Dimi's bridge-port note (3 Dec, corrected), research digest `docs/superpowers/research/2026-12-03-next-version-research.md`, three grilling rounds (this doc records the answers).

## 1. Intent

PluginOS should be the Figma connector you stop thinking about. Today it is the one you fight with: Claude and Steve (two Claude Desktop apps) plus Claude Code sessions each end up on their own server, the plugin talks to only one, and the agent has to be pushed into killing the other app's process before it can work. 1.0 makes several apps, sessions and files coexist without any manual step, lets the designer keep working in Figma while agents work elsewhere, makes agent edits reversible, and extends PluginOS to Figma's 2025-26 surfaces (Draw, Motion, shaders, grid, slots, Slides, FigJam, Buzz).

Audience: public (npm `pluginos`, Figma Community). Dimi's Mac is the reference test bench.

## 2. What is broken today (verified 3 and 8 Dec)

- `~/.pluginos/server.pid.lock` is 0 bytes since 21 Aug. `singleton/lockfile.ts:47-55` never treats an unparseable lock as stale, so every start "proceeds without singleton enforcement" (`singleton/index.ts:58-64`), skips the attach recheck, binds the next free port in 9500-9510 and overwrites `state.json`. Even same-version 0.8.1 processes split (9500 and 9503).
- `role.ts:46-55` attaches only on an exact package-version match; plugin `version-check.ts:22` requires same 0.x minor. Desktop "Claude" runs the 0.8.0 extension + a 0.8.1 config entry; Desktop "Steve" runs a 0.5.0 extension + a 0.8.1 config entry; Claude Code runs unpinned `npx -y pluginos`. Each app session can spawn two servers on different versions.
- 0.5.0 reaps whatever pid is in `~/.pluginos/server.pid` with no handshake. No code inside new versions can negotiate with it.
- Plugin (`ui-entry.ts:281-345`) holds one socket and picks the newest daemon by `startedAt`.
- `figma.fileKey` is private-plugin only. Current source already falls back to a synthetic id (`bridge-plugin/src/utils/file-identity.ts:10-23`, `pluginos_synthetic_id` in root plugin data), but the plugin build installed on Dimi's Mac predates it and reports an empty key, which the server maps to `"unknown"` (`WebSocketPluginBridge.ts:158`), so two files collide in the `files` map. Nothing prevents a stale plugin build from doing this again. A single shared `activeFileKey` (`WebSocketPluginBridge.ts:267`) is retargeted on every call, so two agents on two files ping-pong.
- `run_operation` has a hard 30 s timeout while the op keeps running in Figma; `findAll` scans are synchronous; the 2026-06-20 large-file spec was never built.
- Agents are taught to kill: Dimi's global CLAUDE.md says "Before a new capture run, kill orphaned PluginOS daemons". (Change after 1.0 ships, with Dimi's yes.)

## 3. Goals, non-goals, anti-goals

Goals
1. Claude, Steve and Claude Code sessions run at the same time on separate files, toggling freely, with zero manual steps — even with 0.5.0 / 0.8.0 / 0.8.1 still installed.
2. No Figma links: sessions see open files by name and keep their own target.
3. The designer keeps working (other file, or other page of the same file) while an agent works; the agent never moves their view.
4. Agent edits are reversible: checkpoint + journal revert that never clobbers human edits.
5. Audits of any file size, with progress and cancel, no 30 s cliff.
6. Coverage of Draw, Motion (incl. generation), shaders, grid, slots, variables extensions, annotations, measurements, Slides, FigJam, Buzz.
7. Saved recipes: a working `execute_figma` script becomes a named op.
8. Modern MCP surface: typed results, annotations, server instructions, progress, cancel, list_changed.
9. `pluginos doctor` explains and repairs the machine.

Non-goals (later 1.x): questions across open files, MCP Apps in-chat panels, MCP Tasks / 2026-07-28 revision, compatibility with pre-1.0 servers.

Anti-goals (a failure even if it "works")
- Any "MCP server disconnected" banner in normal use, including handover, upgrade, and short-lived CLI runs.
- Any tool result, hint or doc that tells an agent to kill a process.
- Any change to the user's current page, selection or viewport as a side effect.
- A write landing in a file the session did not target.
- Median op response growing beyond today's ~230 tokens.

## 4. Decisions (from grilling)

| # | Decision | Answer |
|---|---|---|
| R1 | Release shape | One big 1.0 (no 0.9 interim), betas on npm `next` |
| R2 | Mixed versions | One shared server per protocol number; protocol separate from package version; patch/minor versions share. No multi-socket plugin. |
| R3 | Undo | Version-history checkpoint + journal revert of the agent's own changes. Never `figma.triggerUndo` (shared undo stack would undo the human). |
| R4 | View | Never moved as a side effect; explicit `reveal` op only, only in the file the user is in. |
| R5 | Write confirmation | Plan-then-apply only for bulk writes (> 25 nodes or > 1 page) |
| R6 | Draw/Motion depth | Audit + lint + apply presets + generate |
| R7 | Machine cleanup | None now; 1.0 must cope with the messy machine as-is |
| R8 | 1.0 scope | Solid ground + New surfaces + saved recipes |
| R9 | Old servers | 1.0 plugin ignores pre-1.0 servers; doctor and start-up warning name the fix |
| R10 | Doctor | Reports, and offers fixes with a y/n per item for processes, stale files and config pins; extension uninstall stays a printed instruction |
| R11 | Draw/Motion generation | Mix: a set of solid ops + prelude helpers + a reference guide |
| R12 | Dogfooding | `pluginos@next` betas + dev plugin build; ship after one clean week |
| R13 | Recipes | `~/.pluginos/recipes/` by default, `PLUGINOS_RECIPES_DIR` for a shared folder; never stored in Figma files |
| R14 | Revert lifetime | Journal in the file, last 20 bulk writes per session; survives restarts |
| R15 | Same-file agents | Allowed; writes queued per file, reads parallel; result notes recent edits by other sessions |
| R16 | Main scenario | Claude + Steve simultaneously on separate files is the primary acceptance test |

## 5. Approaches considered

Multi-session
- **A. One shared daemon, protocol-gated (chosen).** Builds on B1, which works when the lock works. One port for the plugin, one place for routing, journal and queues.
- B. Plugin connects to every server (southleft figma-console-mcp). Tolerates skew but duplicates routing state per server, makes per-file write queues impossible, and old reapers still kill servers. Rejected (R2).
- C. Streamable-HTTP daemon that every client calls directly. Clean, but Desktop extensions and Claude plugins spawn stdio; would need a stdio shim anyway. Rejected for 1.0.

Undo
- **Journal + checkpoint (chosen)**; Figma undo stack (unsafe, R3); version history only (coarse, manual restore).

Generation on new surfaces
- Ops for everything (brittle against a moving API), guide-only (unreliable), **mix (chosen, R11)**.

## 6. Design

### 6.1 Processes and the daemon role

- Every `pluginos` process is a stdio shim (as in B1, shipped in 0.8.0; its shim, link manager and per-agent McpServer code are reused). The daemon role is held by whoever has bound the **control port** `127.0.0.1:9499` (override `PLUGINOS_CONTROL_PORT`). A TCP bind is atomic and the kernel releases it the instant the process dies, so there is no file to go stale and no unlink race. This replaces pid files and lockfiles entirely; the 0-byte-lock bug class disappears. 9499 sits outside the 9500-9510 range that pre-1.0 servers scan and bind. If 9499 is held by something that is not PluginOS (no valid `/pluginos` answer), the shim reports that in `get_status` and `doctor` rather than guessing another port.
- Shim ↔ daemon traffic runs over a WebSocket on the control port (B1's `/agent` protocol, version bumped).
- State moves to `~/.pluginos/v1/`. Pre-1.0 builds look for `~/.pluginos/server.pid` and cannot find or reap a 1.0 daemon. 1.0 never writes the old files and never reaps anything.
- Handshake carries `protocol` (integer, starts at 1, lives in `shared`) and `packageVersion`. Same protocol → attach, whatever the package versions.
- Handover: when a shim with a newer package version of the same protocol attaches, the daemon schedules a handover at the next idle moment (no request in flight, write queues drained). Sequence: the old daemon sends the newer shim a `HANDOVER` blob (sticky targets per session, open `plan_id`s, session labels), closes its plugin listener and the control port, and keeps its own stdio shim alive; the newer shim binds the control port and a plugin port and becomes daemon; every shim's link manager reconnects (requests arriving in the gap are held in the shim and retried, as B1 already does for promotion); plugins reconnect within 2 s via discovery. Journals live in the Figma files, so no ownership moves. If the new bind fails, the old process re-binds and stays daemon. Shim stdio never closes. Clients get `tools/list_changed`.
- Different protocol: the shim does not start a competing daemon on the shared state dir. It serves its tools with a clear error and `get_status` explaining which versions are running and which pin to change. (Future protocols get their own `~/.pluginos/v<N>/`.)
- Idle exit: the daemon exits 2 min after the last shim detaches, freeing its port. A daemon with shims but no plugin stays (sessions are waiting) and says so in `get_status`.
- The plugin port is any free port in 9500-9510 (Figma's `devAllowedDomains` limits the range). Old servers may occupy some ports; that is fine.

### 6.2 Plugin discovery and connection

- Install path stays as today: the bridge plugin is imported from manifest as a development plugin (`npx pluginos install`), which is what makes `devAllowedDomains` localhost access work. Plugin data written by this build is namespaced to plugin id `1626608701431483287`; keep that id.
- The plugin scans 9500-9510 for `GET /pluginos` returning `{product:"pluginos", protocol:1, role:"daemon", packageVersion, startedAt}`. It ignores anything else, including 0.x servers. By construction there is at most one 1.x daemon; if two answer (handover window), it prefers `role:"daemon"` then the newest.
- Every file in which the plugin is open connects its own socket to the daemon. Reconnect keeps the 0.8 never-give-up loop.
- Background tabs (assumption to confirm in build task 1): heartbeats tolerate gaps up to 120 s before a file is marked `stale` (not disconnected). Long scans yield by awaiting a daemon "continue" message rather than `setTimeout`, so hidden-iframe timer throttling cannot stall them. The plugin reports `document.visibilityState`; `get_status` shows `background: true` and warns that responses may be slower.

### 6.3 File identity and targeting

- File id: `figma.fileKey` when present (private builds), otherwise the existing `pluginos_synthetic_id` from root plugin data (kept, so files already stamped by 0.7+ keep their id), otherwise a new `syn_` id stamped on first connect, with `stampedAt` and the file name at stamping. The REST-verified key path stays as is. If two connected files present the same id (duplicated file), the daemon tells the more recently connected one to re-stamp a fresh id. An empty id is a protocol error, never `"unknown"`.
- Each session has its own target file. Resolution order for any call:
  1. explicit `file` argument (id or case-insensitive name, unique match);
  2. the session's sticky target;
  3. exactly one file connected → that file, becomes sticky;
  4. otherwise: if the client supports elicitation, ask the user to pick from file names. If it does not (Claude Desktop support unverified): **reads** go to the file the user was most recently active in, with a `_target_note` naming it; **writes** return an error listing files by name, because a write in the wrong file is an anti-goal. Agents are expected to name the file once (the server instructions say so), after which it is sticky.
- `list_files` returns name, id, current page name, `background`, `lastUserActivityAt`, and which sessions target it.
- `use_file` (a tool argument on `list_files`, or op) sets the sticky target. No URLs needed anywhere.

### 6.4 Never move the user

- The prelude that wraps `execute_figma` code replaces `figma.setCurrentPageAsync`, `figma.currentPage = …`, `figma.viewport.center/zoom/scrollAndZoomIntoView` and `PageNode.selection =` with guarded versions that throw `PLUGINOS_FOCUS_GUARD` unless the call is inside `reveal`. Non-current pages are reached with `page.loadAsync()`. Server-side lint warns on these calls before sending.
- Built-in ops are audited for the same calls; a test asserts none run.
- Page and selection semantics for agents: every op already accepts `page_name` / `page_id`; 1.0 adds `node_ids` to every op that takes `scope`. `scope: "selection"` means the user's selection in that file, read only (reading it moves nothing); when a file is in a background tab or the selection is empty, the result says so and suggests `page` or `node_ids`. Work on another page goes through `page.loadAsync()`; ops never call `setCurrentPageAsync`.
- `reveal` op: selects and zooms to nodes, only when the target file is the one the user is active in, only when the agent was asked to show something.

### 6.5 Writes: queue, plan, checkpoint, journal, revert

- Every op declares `kind: read | write`. `execute_figma` is `write` unless called with `readOnly: true` (then writes throw via the prelude).
- The daemon keeps one write queue per file; reads run in parallel. A write result includes `_note` when another session wrote to the same file in the last 5 min.
- Bulk writes (> 25 nodes or > 1 page, decided by a dry run) return `{plan_id, summary, counts, sample}` instead of applying. `run_operation` with `plan_id` applies it. Plans expire after 10 min or when any affected node changes.
- Checkpoint: before applying a bulk plan, and before a session's first write in a file (once per session per file), call `figma.saveVersionHistoryAsync("PluginOS · <session label> · <op>")`. Version history is visible to collaborators, so this is deliberately sparse; `PLUGINOS_CHECKPOINTS=off` disables it. If the call returns null or fails (view-only file, permissions), the write proceeds and the journal notes "no checkpoint".
- Journal: each write records, per touched node, the property values before and after. Built-in write ops declare the properties they touch and are **fully reversible**. `execute_figma` is **best-effort**: created and removed node ids come from a `documentchange` listener; before-values are captured by prelude setter wrappers for a fixed list (name, visible, opacity, x, y, width, height, rotation, fills, strokes, effects, characters, layout and auto-layout props, bound variables, component properties); anything else is listed as "not journaled — restore checkpoint <name>". Stored in `figma.root` plugin data, one key per entry (`pluginos/journal/<sessionId>/<n>`), last 20 bulk writes per session, each entry capped at 64 KB of JSON; larger entries keep node ids plus the checkpoint reference only.
- `revert` op: undoes the session's last N entries (or a given entry). For each node, it restores before-values only if the current value still equals the recorded after-value; otherwise it skips that node and reports it ("changed by someone since"). Created nodes are removed only if unchanged. Where a property could not be journaled, the result names the checkpoint to restore by hand.
- Every write stamps touched nodes with `pluginos/lastEditedBy` (session label, time), enabling "what did the agent change" queries.

### 6.6 Session identity

Label = MCP `clientInfo.name` + host app (detected from the process ancestry: Claude.app vs a `--user-data-dir` profile such as Steve, Claude Code, Cowork) + optional `PLUGINOS_SESSION_LABEL`. Shown in the plugin panel, journal entries, checkpoints and `get_status`.

### 6.7 MCP surface

- Tools stay six: `list_operations`, `run_operation`, `execute_figma`, `get_status`, `list_files`, `wait_for_reconnect` (the last one now returns immediately with a reason when the plugin is on another server or version).
- Register with `registerTool`: `outputSchema` + `structuredContent`, with a compact text mirror in `content`. Annotations: `get_status`, `list_*` read-only; `run_operation` / `execute_figma` not read-only, destructive hint true.
- Server `instructions` carry the scope / confirm / hint / file-targeting protocol, shrinking the skill.
- Server version reported from package.json (today hard-coded `0.1.0`).
- Progress: if the client sends a progress token, ops report per batch/page. Cancellation (`notifications/cancelled`) sends `cancel` to the plugin; ops check a cancel flag between batches. No fixed 30 s timeout: a call fails only after 60 s without progress, or the client's own limit.
- `list_operations` returns categories first unless a category is given (keeps the growing catalogue cheap); `tools/list_changed` fires when recipes change.
- Spec revision stays 2025-11-25 on the current SDK line (`@modelcontextprotocol/sdk` 1.32.1 resolved; `registerTool`, `outputSchema`, elicitation and `list_changed` are available there; raise the `^1.12.0` floor in package.json to `^1.32.1`). Tasks and 2026-07-28 are a 1.x item once Desktop supports them.
- Hard output cap per result (48 KB) with a truncation `_hint`.

### 6.8 Large files

Adopt the 2026-06-20 large-file robustness spec: budgeted scans with `start` / `next_offset` paging, page-by-page loading (`page.loadAsync`) instead of `loadAllPagesAsync`, prelude helpers `allPages()` / `pageByName()`, and the `execute_figma` error rewrite. Combined with progress, this replaces the 30 s cliff.

### 6.9 New and changed operations

Read/orientation
- `overview`: pages, top-level frame counts, components/sets, variable collections and modes, styles, heavy effects, editor type. The recommended first call.
- `screenshot`: PNG rendered in the plugin (`exportAsync`), long side ≤ 800 px by default, returned as MCP image content.
- `reveal` (see 6.4), `checkpoint`, `revert`, `journal` (list this session's / all sessions' entries).

Draw
- `audit_strokes`, `audit_effects` (blur / glass / noise / texture cost per page), `apply_stroke_style` (taper, brush presets, variable width), `normalize_effects` (to effect styles), `create_repeat` (linear/radial), `apply_pattern`, `create_text_path`.

Motion (runtime-gated; ops return `unsupported` with reason when not enabled)
- `audit_motion` (durations, easing not bound to easing/timing variables, animations on top-level frames), `lint_motion`, `apply_animation_style`, `create_stagger`, `set_keyframes` (manual keyframe tracks), `export_motion` (MP4/GIF/WEBM written by the server to a path the result returns).

Shaders: `list_shaders`, `apply_shader` (with property presets), `audit_shader_usage`.
Layout and components: `audit_grid_layouts`, `convert_to_grid`, `audit_slots`, `fill_slot`.
Variables: `audit_theme_overrides` (extended collections), `library_variable_coverage`.
Docs: `export_annotations`, `generate_spacing_specs` (measurements).
Other editors (manifest `editorType` adds `figjam`, `slides`, `buzz`; `list_operations` filters by the file's editor): `audit_deck`, `board_to_table`, `buzz_bulk_fill`.
Prelude helpers for generation: `motion.*` (tracks, stagger, easing from variables), `draw.*` (brush, taper, repeat, pattern), `shader.*`. A reference file in the Claude plugin (outside the 1150-token skill) teaches the long tail.

Typings: bump `@figma/plugin-typings` from 1.125.0 to 1.143.0 (latest on npm 8 Dec). The installed 1.125 lacks Motion, shaders and Draw strokes; Figma's own current API typings (`figma-use/references/plugin-api-standalone.d.ts` in the official Figma Claude plugin) contain `manualKeyframeTracks`, `ShaderPaint`, `complexStrokeProperties` and `exportAsync` `MP4`/`GIF`/`WEBM`. Build order: bump typings first and confirm each surface compiles; any API missing from 1.143 is cut from 1.0, not stubbed. Every new-surface op also feature-detects at runtime. `export_motion`: the plugin calls `exportAsync` (bytes in the plugin sandbox), streams them in chunks over the socket, and the server writes the file.
Editors: manifest `editorType` becomes `["figma", "figjam", "slides", "buzz"]`; Dev Mode is out of scope for 1.0.

### 6.10 Saved recipes

- `run_operation({name:"save_recipe", params:{name, description, params_schema, code}})` lints the code, stores `<name>.js` + `<name>.json` in the recipes dir, and fires `tools/list_changed`.
- Recipes appear under category `custom` in `list_operations` with `recipe: true`, and run through `run_operation` like any op (executed via the `execute_figma` path, with the same guards, queue and journal).
- `delete_recipe`, `list_recipes` ops. Recipes are never written into Figma files.

### 6.11 `pluginos doctor`

`npx pluginos@<v> doctor [--fix]` reports:
- running PluginOS processes: version, port, role, parent app (Claude / Steve / Claude Code / Cowork / other), attached sessions, connected files;
- every Desktop profile under `~/Library/Application Support/*/` that has `Claude Extensions` or `claude_desktop_config.json`: installed PluginOS extension version and config entries, flagging duplicates and stale pins (Windows: `%APPDATA%` equivalents);
- Claude Code: `~/.claude.json`, project `.mcp.json`, installed Claude plugin `.mcp.json` pins;
- npx cache copies of `pluginos` and their versions;
- leftover pre-1.0 state (`~/.pluginos/server.pid*`, `state.json`).

`--fix` offers, each with y/n: stop stray pre-1.0 servers, remove stale pre-1.0 state files, rewrite pins in config JSON (backup `*.bak` first), clear stale npx copies. Extension uninstall/update is printed as steps. The same diagnosis (without fixes) feeds `get_status` and a one-time start-up warning in the first tool result.

### 6.12 Plugin panel

```
PluginOS 1.0 · connected · DS Core
─────────────────────────────────
● Claude (Steve)    audit_motion · page 2/14
● Claude Code       idle · target: Checkout v3
○ Claude            not targeting this file
─────────────────────────────────
Last edit: Claude (Steve) · 2 min ago · revertable
```
One row per session attached to the daemon, marked when it targets this file. Version mismatch and "old servers running" states keep the sticky banners from 0.8, now naming the pin to change.

### 6.13 Pins and install

- Claude plugin `.mcp.json` pins `pluginos@<exact version>`; `bump-lockstep.cjs` updates it with the DXT manifest and packages.
- INSTALL.md and the setup skill recommend exactly one entry per app and tell users to run `doctor` after installing.

## 7. Acceptance tests

Automated (CI, multi-process, under `PLUGINOS_PORT_RANGE` and a temp HOME):
1. Three shims of mixed patch/minor versions of protocol 1 → one daemon, `attachedAgents: 3`, all see the mock plugin's file.
2. A fake pre-1.0 server holding 9500 and writing `~/.pluginos/server.pid` → 1.0 daemon unaffected, plugin ignores the fake.
3. Kill the daemon host with SIGKILL → a surviving shim becomes daemon; no shim's stdio closes; the control port is re-bound by the survivor within 2 s.
4. Handover to a newer package version while idle → no stdio closes, plugins reconnect, `list_changed` sent.
5. Two mock files with the same stamped id → one is re-stamped; `list_files` shows two.
6. Two sessions targeting two files, interleaved writes → each write lands in its own file.
7. Focus guard: `execute_figma` calling `setCurrentPageAsync` / viewport / selection throws unless inside `reveal`.
8. Revert after a human edit to one of the touched nodes → that node skipped and reported, others restored.
9. Progress and cancel on a paged scan.

Manual on Dimi's Mac (beta gate, nothing cleaned up first):
10. Claude and Steve sessions simultaneously on two different files, toggling apps for an hour: zero processes killed, zero disconnect banners, zero plugin reopens, with 0.5.0 / 0.8.0 / 0.8.1 still installed.
11. Background tab: agent runs a long audit in file A while Dimi works in file B; measure throughput hidden vs visible; Dimi's view never moves. (Build task 1 — confirms 6.2's assumptions.)
12. Same file, other page: agent edits page 3 while Dimi edits page 1; Dimi's view and selection unchanged.
13. Close Claude, open Steve 5 min later: Steve's session finds the plugin without reopening it.
14. `doctor` on the messy machine lists every stale entry above and fixes those approved.

## 8. Rollout

1. Build task 1: background-tab measurement with the current 0.8.1 plugin (needs Dimi ~2 min).
2. Betas `1.0.0-beta.N` on npm `next`, dev plugin build imported from manifest; Dimi uses them for real work.
3. Ship 1.0.0 after one week with no multi-session incident; Community plugin update; CHANGELOG with migration notes (pre-1.0 servers ignored, run `doctor`).
4. After ship, ask Dimi to change his global CLAUDE.md line about killing daemons to "run `pluginos doctor`".

## 9. Calls made without Dimi (review these)

- Daemon role = exclusive bind of control port 127.0.0.1:9499, not a lock file or socket file.
- Handover transfers sticky targets and open plans; requests in the gap are held and retried by the shim.
- Without elicitation: reads auto-pick the most recently active file (with a note), writes require a named file.
- Checkpoints: once per session per file plus before bulk applies; `PLUGINOS_CHECKPOINTS=off` opt-out.
- `execute_figma` revert is best-effort over a fixed property list; built-in ops are fully reversible.
- Existing `syn_` file ids are kept; installs stay "import from manifest".
- Editors: Figma, FigJam, Slides, Buzz; no Dev Mode in 1.0.
- Typings to 1.143.0 first; any new-surface API missing there is cut, not stubbed.
- Idle daemon exit after 2 min; screenshots ≤ 800 px; 48 KB result cap; plan threshold 25 nodes or > 1 page.

## 10. Left to the builder

- Exact message shapes (`DEMOTE`, `continue`, `cancel`, file re-stamp) in `shared/protocol.ts`.
- How the shim detects its host app (best-effort; macOS is the reference, Windows must work for everything except host-app labels).
- The journal's encoding and size caps, and how before-values are captured for `execute_figma`.
- Op parameter schemas for the new surfaces, guided by the Figma typings and `figma-use-motion` references.
- How to split the work into PRs, and test fixtures.
