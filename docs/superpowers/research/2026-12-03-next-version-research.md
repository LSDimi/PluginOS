# Next-version research digest (2026-12-03)

Inputs: Dimi's bridge-port suggestion (Downloads/pluginos-bridge-port-suggestion.md), four Sonnet research agents.

## Root cause of the multi-session split (verified)
- `~/.pluginos/server.pid.lock` is 0 bytes, dated 2026-08-21, no holder alive.
- `singleton/lockfile.ts:47-55` only clears a lock whose pid parses and is dead. Empty lock -> never stale -> `acquired:false` after ~1s.
- `singleton/index.ts:58-64` then "proceeds without singleton enforcement", skipping `recheckAttachable` and pid reap. `daemon.ts` binds next free port, overwrites state.json. Older daemons become invisible but live.
- Live: 9500 (0.8.1 repo), 9502 (0.8.0 Desktop, pinned), 9503 (0.8.1 npx), all separate.
- Plugin (`ui-entry.ts:281-345`) ranks daemons newest-first and holds exactly one socket.
- Role policy attaches only on exact version; skew -> bind/reap. B2 (handover) never shipped.
- fileKey: no `enablePrivatePluginApi`; `figma.fileKey` undefined; synthetic `syn_` id exists in source but installed plugin is likely older; server maps empty key to `"unknown"`, Map collision.
- Idle daemons with attached shims but no plugin never exit.
- claude-plugin `.mcp.json` spawns unpinned `npx -y pluginos`; Desktop pins exact version -> skew guaranteed.

## Current surface gaps
- 6 tools, plain-text JSON; no outputSchema/structuredContent, annotations, resources, prompts, progress, cancel. McpServer version hardcoded "0.1.0".
- run_operation hard 30s timeout; op keeps running in Figma, result discarded. execute_figma max 30s, never cancelled.
- Large-file robustness spec (budgeted scans, pagination, allPages helpers) NOT shipped. findAll synchronous.
- 29 ops / 15 categories; categories assets, annotations, data, custom empty.

## MCP capabilities (no "MCP 2.0"; latest stable revision 2026-07-28)
- Safe now: annotations, outputSchema+structuredContent, server instructions, progress + cancellation, list_changed.
- Tasks: Claude Code >= 2.1.304 only, requires 2026-07-28 revision; not Desktop. 2026-07-28 disables Claude Code channels.
- Elicitation (form/URL) in Claude Code since ~2.1.76; becomes MRTR `input_required` in 2026-07-28.
- MCP Apps (ui://) render in Desktop/web, not Code; reported rendering bugs.
- TS SDK v2 serves both eras; v1.32 can stay on 2025 revision.
- Sources: modelcontextprotocol.io 2025-11-25 changelog, blog 2026-07-28, code.claude.com/docs/en/mcp.md, SEP-1865.

## Competitor ideas (ranked)
1. Plugin connects to every live server (southleft figma-console-mcp, ports 9223-9232).
2. Connections keyed by file key; refuse cross-file writes without explicit key.
3. Lazy toolsets / category-first discovery.
4. Dry-run + plan id for bulk writes.
5. Central hard output cap + truncation hint (Figma: 48 KB).
6. Tiered reads: outline then detail.
7. Plugin-runtime screenshot op + create/screenshot/iterate loop.
8. Atomic batch variable/token setup, DTCG import/export.
9. high_level_overview orientation op.
10. Skills per write workflow (Figma figma-use pattern).
11. Library search op.
12. Code Connect / parity / WCAG lint.
13. FigJam + Slides ops, Mermaid in/out.
14. Optional loopback Streamable HTTP shared mode.
15. Undo journal / revert_last (no competitor documents undo).
