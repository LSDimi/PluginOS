---
paths:
  - "packages/**"
---

# Architecture

PluginOS is a **token-efficient MCP bridge** between LLM agents and Figma. It exposes only 5 MCP tools instead of 80+, with operations discovered dynamically at ~230 tokens/call.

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

- **mcp-server** — Node.js MCP server (`npx pluginos`). Entry: `bin/pluginos.js` -> `src/index.ts`. Starts HTTP server, WebSocket server, and MCP stdio transport. Defines 5 tools: `list_operations`, `run_operation`, `execute_figma`, `get_status`, `list_files`.
- **bridge-plugin** — Figma plugin that runs inside Figma's sandbox. `code.ts` handles figma.* API calls, `ui-entry.ts` bridges WebSocket <-> plugin postMessage. UI tests run under happy-dom via Vitest.
- **shared** — Shared TypeScript types and protocol definitions (`OperationManifest`, message factories). Pure types, no runtime deps.
- **claude-plugin** — Claude Code plugin (`/pluginos-figma` skill + ops reference). Contains `sync-ops.ts` script to regenerate the operations reference from the bridge-plugin registry. Skill budget enforced at 1150 tokens in CI.

## Key Patterns

**Operation Registry** (`bridge-plugin/src/operations/registry.ts`): Operations self-register via `registerOperation()` and are imported in `operations/index.ts`. Each operation has a manifest (name, category, params, returns) and an async `execute` function with full `figma.*` access.

**Two Execution Paths**: `run_operation` dispatches to pre-built operations (33 registered; write ops are journaled and gated by plans above 25 nodes or 1 page). `execute_figma` runs arbitrary JS in the plugin sandbox behind a focus guard, with `readOnly` and a best-effort journal (fallback for custom logic, 5s default / 120s max timeout; long scripts report `PluginOS.progress(done, total)`).

**Request Correlation**: Each WebSocket message gets a unique ID (`req_${++counter}_${Date.now()}`). Responses are matched back via a `Map<id, resolve/reject>` with timeout handling.

**Port Auto-Discovery**: Server finds first available port in 9500-9510. Plugin scans the same range to connect. Reconnects with backoff `[1s, 3s, 5s, 10s]` for ~30s, then falls back to a quiet 15s slow poll that never gives up; the version-mismatch view stays sticky while polling continues.

**Multi-File Support**: the bridge tracks connected files by stable file id (one socket per file). Each session resolves its own target (`targeting.ts`, spec 6.3): explicit `file`, its sticky target, the lone file if no other session targets it, else elicitation. Writes never fall back to the most recently active file; only untargeted reads do, with a `_target_note`. `execute_figma` is a write unless `readOnly: true`; `run_operation` is a read only for ops in `READ_ONLY_OPS` (`shared/src/operation-kinds.ts`, fail closed: unknown ops are writes). A missing sticky target (also when `file` names it) is waited for (10 s), never swapped, and errors never suggest another session's file; a different file name under the target's id on a new connection stops writes.

**Bootloader Pattern**: Plugin UI loads a minimal `bootloader.html` that fetches fresh `ui.html` from the HTTP server, allowing UI updates without plugin rebuild.

**Serialization** (`bridge-plugin/src/utils/serializer.ts`): Handles circular refs, caps arrays at 200 items, limits object depth to 5 levels. Operations return structured summaries, not raw node dumps.

**Discovery and Handshake**: the plugin (and bootloader) probe `GET /pluginos` on 9500-9510 and only connect to a `DiscoveryInfo` with `product: "pluginos"` and the plugin's `protocol` (`role: "daemon"` before `handover`, then newest), so pre-1.0 servers are ignored. The server sends `SERVER_HELLO { protocol, packageVersion }`; only `protocol` decides compatibility (mismatch UI points to `npx pluginos doctor`). The plugin answers `ping` with `pong` in the UI layer, reports tab `visibility` and `lastUserActivityAt` in its status, and re-stamps a fresh `syn_` id when the server sends `restamp` (duplicated file).

**Multi-Session Daemon** (`mcp-server/src/daemon.ts`, `src/shim/`): every `pluginos` process is a stdio shim; whoever binds control port 9499 holds the daemon role (bridge + HTTP + `/agent`). No singleton lock or pid file: the TCP bind is the lock, so a crash of the host frees it and a surviving shim promotes. Same protocol attaches whatever the package version; a newer 1.x takes over by handover at an idle moment. Each shim holds its session's sticky target (`SESSION_TARGET`) and hands it back on every re-attach. The daemon exits 120 s after its last shim detaches.
