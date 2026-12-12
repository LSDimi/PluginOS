---
paths:
  - "packages/**"
---

# Architecture

PluginOS is a **token-efficient MCP bridge** between LLM agents and Figma. It exposes only 6 MCP tools instead of 80+, with operations discovered dynamically at ~230 tokens/call.

## Data Flow

```
Agent A ──[MCP stdio]──→ pluginos (shim, may host the daemon role)
Agent B ──[MCP stdio]──→ pluginos (shim) ──[WS /agent, control port 9499]──┐
                                                                           ▼
                       daemon role: control port 9499 (/agent, /pluginos)
                                  + plugin port 9500-9510 (WS /, HTTP /ui.html, /pluginos)
                                        │                    │
                                        │ WebSocket (path /) │ HTTP
                                        ▼                    ▼
                              Figma Bridge Plugin      Bootloader UI fetch
```

## Monorepo Packages (`packages/`)

- **mcp-server** — Node.js MCP server (`npx pluginos`). Entry: `bin/pluginos.js` -> `src/index.ts`. Starts HTTP server, WebSocket server, and MCP stdio transport. Defines 6 tools (`list_operations`, `run_operation`, `execute_figma`, `get_status`, `list_files`, `wait_for_reconnect`), registered with `registerTool` (output schemas, annotations, real package version).
- **bridge-plugin** — Figma plugin that runs inside Figma's sandbox. `code.ts` handles figma.* API calls, `ui-entry.ts` bridges WebSocket <-> plugin postMessage. UI tests run under happy-dom via Vitest.
- **shared** — Shared TypeScript types and protocol definitions (`OperationManifest`, message factories). Pure types, no runtime deps.
- **claude-plugin** — Claude Code plugin (`/pluginos-figma` skill + ops reference). Contains `sync-ops.ts` script to regenerate the operations reference from the bridge-plugin registry. Skill budget enforced at 1150 tokens in CI.

## Key Patterns

**Operation Registry** (`bridge-plugin/src/operations/registry.ts`): Operations self-register via `registerOperation()` and are imported in `operations/index.ts`. Each operation has a manifest (name, category, params, returns) and an async `execute` function with full `figma.*` access.

**Two Execution Paths**: `run_operation` dispatches to pre-built operations (62 registered; write ops are journaled and gated by plans above 25 nodes or 1 page). `execute_figma` runs arbitrary JS in the plugin sandbox behind a focus guard, with `readOnly` and a best-effort journal (fallback for custom logic, 5s default / 120s max timeout; long scripts report `PluginOS.progress(done, total)`).

**Request Correlation**: Each WebSocket message gets a unique ID (`req_${++counter}_${Date.now()}`). Responses are matched back via a `Map<id, resolve/reject>` with timeout handling.

**Port Auto-Discovery**: Server finds first available port in 9500-9510. Plugin scans the same range to connect. Reconnects with backoff `[1s, 3s, 5s, 10s]` for ~30s, then falls back to a quiet 15s slow poll that never gives up; the version-mismatch view stays sticky while polling continues.

**Multi-File Support**: the bridge tracks connected files by stable file id (one socket per file). Each session resolves its own target (`targeting.ts`, spec 6.3): explicit `file`, its sticky target, the lone file if no other session targets it, else elicitation. Writes never fall back to the most recently active file; only untargeted reads do, with a `_target_note`. `execute_figma` is a write unless `readOnly: true`; `run_operation` is a read only for ops in `READ_ONLY_OPS` (`shared/src/operation-kinds.ts`, fail closed: unknown ops are writes). A missing sticky target (also when `file` names it) is waited for (10 s), never swapped, and errors never suggest another session's file; a different file name under the target's id on a new connection stops writes.

**Bootloader Pattern**: Plugin UI loads a minimal `bootloader.html` that fetches fresh `ui.html` from the HTTP server, allowing UI updates without plugin rebuild.

**Serialization** (`bridge-plugin/src/utils/serializer.ts`): Handles circular refs, caps arrays at 200 items, limits object depth to 5 levels. Operations return structured summaries, not raw node dumps.

**Discovery and Handshake**: the plugin (and bootloader) probe `GET /pluginos` on 9500-9510 and only connect to a `DiscoveryInfo` with `product: "pluginos"` and the plugin's `protocol` (`role: "daemon"` before `handover`, then newest), so pre-1.0 servers are ignored. The server sends `SERVER_HELLO { protocol, packageVersion }`; only `protocol` decides compatibility (mismatch UI points to `npx pluginos doctor`). The plugin answers `ping` with `pong` in the UI layer, reports tab `visibility` and `lastUserActivityAt` in its status, and re-stamps a fresh `syn_` id when the server sends `restamp` (duplicated file).

**Multi-Session Daemon** (`mcp-server/src/daemon.ts`, `src/shim/`): every `pluginos` process is a stdio shim; whoever binds control port 9499 holds the daemon role (bridge + HTTP + `/agent`). No singleton lock or pid file: the TCP bind is the lock, so a crash of the host frees it and a surviving shim promotes. Same protocol attaches whatever the package version; a newer 1.x takes over by handover at an idle moment. Each shim holds its session's sticky target (`SESSION_TARGET`) and hands it back on every re-attach. The daemon exits 120 s after its last shim detaches.

**Tool Surface** (`mcp-server/src/server.ts`): tools use `registerTool` with `outputSchema`, `structuredContent` and annotations. Every tool result is capped at 48 KB (`result-cap.ts`, `RESULT_CAP_BYTES = 49152`); over the cap the largest arrays are trimmed and a truncation `_hint` is added. `list_operations` is categories-first (`category: "all"` returns everything). `SERVER_INSTRUCTIONS` (`instructions.ts`, max 2500 chars) is sent in the MCP initialize result by the shim and carries the targeting, scope, confirm and safe-write rules the skill used to hold.

**Progress and Cancel** (`shared/src/protocol.ts`): the daemon always asks the plugin for `PROGRESS`; it forwards MCP progress notifications only when the client sent a `progressToken`. The call has a 60 s idle timeout (`IDLE_TIMEOUT_MS`) that every `PROGRESS` resets (a write also waits up to the checkpoint window). Cancelling in the agent travels shim -> daemon -> plugin as `CANCEL`, which sets `ctx.isCancelled()`. `execute_figma` scripts call `PluginOS.progress(done, total, message)` (bound per script).

**Editors**: the bridge manifest `editorType` is `["figma", "figjam", "slides", "buzz"]` (no Dev Mode). An op manifest may set `editors`; `list_operations` filters by the file's editor and `run_operation` returns `unsupported_editor` before touching any API.

**Saved recipes** (`mcp-server/src/recipes/`): `save_recipe` / `list_recipes` / `delete_recipe` are daemon-side ops; recipes live in `stateDirV1()/recipes/<name>.js` + `.json`, show in the `custom` category and run through the `execute_figma` path (same guards, queue, journal). Names that match built-ins are rejected; params are passed as JSON data.

**Exported files** (`mcp-server/src/exports.ts`): an op result `_file: { data (base64), mimeType, name }` is written under `stateDirV1()/exports` and replaced by `file: { path, bytes, mimeType }` before the 48 KB cap (`withFile` in `server.ts`).

**Budgeted Scans** (`bridge-plugin/src/operations/budget.ts`): the 19 guarded page-scan ops run through `budgetedScan`: a 22 s budget (`SCAN_BUDGET_MS`), checked every 2000 nodes (`SCAN_CHECK_INTERVAL`). Over budget they return `partial: true` and `next_offset`; the caller re-runs with `start`. `overview` maps a file cheaply; `screenshot` returns a PNG (default 800 px, 100-1600) which the server turns into MCP image content. `PluginOS.allPages()` / `pageByName()` load pages on demand; a page that is not loaded raises `PLUGINOS_PAGE_NOT_LOADED` with the original Figma text kept.
