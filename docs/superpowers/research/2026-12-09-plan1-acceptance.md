# Plan 1 manual acceptance (Task 11): 2026-12-09

Build: local `1.0.0-beta.1` from `feat/v1.0`, run in both Claude Desktop apps with `node packages/mcp-server/bin/pluginos.js`. Bridge plugin installed to `~/.pluginos/bridge` with `pluginos install`. Old Desktop extensions were turned off. Figma files: **TheUH** (Claude) and **Mindmap** (Steve).

## Results

| Test | Result | Evidence |
|---|---|---|
| Host-app labels | Pass | `get_status` reports `local-agent-mode-pluginos (Claude)` and `… (Steve)` |
| One daemon, nothing killed | Pass | One daemon on 9499 (plugin port 9500); 5 agents attached; no process was killed during the session |
| Sticky targets per session | Pass | `list_files use=` gave Claude → TheUH and Steve → Mindmap; `targetedBy` shows each label on its own file |
| Writes land in own file (spec test 10) | Pass | Steve made a frame, recoloured it and deleted it in Mindmap (34–43 ms each) without naming the file; Claude did the same in TheUH; Dimi checked both files in Figma |
| Plugin reload mid-session | Pass | TheUH plugin closed and reopened, then Claude renamed its frame without naming the file: it landed in TheUH (same file id after reconnect) and Mindmap was never offered |
| Both apps quit for 10+ min, reopened | Pass | The old daemon exited on its own. A new daemon started, and both Figma files reconnected without reopening the plugin |
| Quit one app (spec test 13) | Pass | Claude quit with Steve open: the daemon moved to Steve's side within seconds, on the same plugin port; Steve's target, Mindmap, stayed connected after 5 min; no banner, no plugin reopen |
| Doctor report (spec test 14) | Pass after fix | The first run gave 2 false errors on turned-off extensions and missed the unpinned Claude Code plugin; fixed in 624a229 (reviewed). The rerun showed 0 errors and 8 correct findings |
| Doctor `--fix` | Pass | Dimi answered y to 5 prompts: 4 old npx copies and the empty pre-1.0 lock file. "5 fix(es) applied". The rerun leaves 3 manual items: 2 turned-off extensions and the Claude Code plugin to update after publishing. The daemon was unaffected |

## Findings

- **Stray 0.8.1 server on 9501:** the Claude Code PluginOS plugin (cache 0.8.1) runs `npx -y pluginos` unpinned. In Claude-app agent sessions outside the repo, that resolves to npm `latest` (0.8.1). The new bridge ignores it and `get_status` warns about it. The fix is the plugin update shipped with 1.0, whose `.mcp.json` is pinned.
- **Sticky target and restarts:** a session's sticky target lasts as long as its shim process. After a full app restart, the session starts without a target (by design).
- **Minor (deferred):** doctor `--fix` prints no per-item confirmation after a removal; only the final count.
- **Minor (deferred):** the unpinned-spec warning says "older than this X". That becomes false once 1.x is npm `latest`, so soften it at release.
- **Minor (deferred):** the label prefix is the raw MCP client name (`local-agent-mode-pluginos`). Cosmetic.
- **Fixed after the test:** two open files with the same name plus a disconnected own target could bind the other session's file by name. Now a `file` that names the session's own target always means that file, by id.
