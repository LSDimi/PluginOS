# Plan 3 manual acceptance (Task 11): 2026-12-12

Build: `1.0.0-beta.4` (npm `next`; both Claude desktop apps run `pluginos@next`), bridge plugin installed with `npx pluginos@1.0.0-beta.4 install` (status features `safe-writes`, `progress`; prelude `1.0.0-beta.4`). Run 2026-12-12. Figma files: **PluginOS smoke** and **TheUH** (4 pages, 1922 nodes; largest page Posts, 1062 nodes).

## Results

| Test | Result | Evidence |
|---|---|---|
| `overview` on the large file (spec test 9) | Pass | TheUH: 4 pages with frame/component counts, 13 paint + 7 text styles, 835 ms |
| Progress shows in the agent app | Not observed | The 40 s progress script ran in TheUH, but the Claude desktop app moved the call to a background task, so no progress UI was shown. Covered by unit and integration tests |
| `lint_styles` partial result resumes with `start` | Not testable here | Posts has 1062 nodes; the budget is checked every 2000 nodes, so even `scan_budget_ms: 1` finished whole (1062/1062, 319 issues, 107 ms). Needs a page over 2000 nodes; unit tests cover it |
| Cancel reaches the plugin; panel running card clears | Pass | The 40 s read-only script was cancelled at ~10 s (task stop, which sends MCP `notifications/cancelled`). The panel shows `execute_figma` ✗ and the session back to idle; no stuck card. (`lint_styles` finished in 107 ms, too fast to cancel, so a long `execute_figma` script stood in) |
| `screenshot` of a frame on another page; view does not move | Pass | Frame 2:69 on Templates rendered at 400 px (24.9 KB) while the user stayed on Posts; page, selection (0) and viewport unchanged afterwards |
| Panel follows Figma dark theme on open | Pass | Dimi confirmed the panel is dark with Figma in dark theme |
| `doctor` shows `@next` as info | Pass | Both desktop configs reported as INFO "the beta channel; it starts the newest beta each time"; 0 errors |
| Esc on a long `execute_figma` write while a second session queues a write: second waits | Pass | Two separate PluginOS clients on PluginOS smoke. A: 20 s write, cancelled at 2.0 s. B queued its write at 2.9 s (wall 1797085211460). A really ended at 1797085229961; B ran at 1797085231422, 20.0 s after queuing and 1.5 s after A ended. Test nodes removed afterwards |
| `overview` on the smoke file | Pass | 1 page, 7 top-level, 2 frames, 1 component, 1 variable collection, 6 ms |
| `screenshot` returns MCP image content, no upscaling | Pass | 900×300 frame rendered 800 px wide (1961 B); 31×100 component rendered at native size (441 B), not 800 px |

## Findings

- **Known gap confirmed:** after the test, the "Also edited by" note named only session B. The cancelled write from session A, which really ran, is not credited (logged as a Plan 4 follow-up in PR #81).
- **Background tool calls:** the Claude desktop app moves a long MCP call to a background task when the user sends a message, so its Stop button no longer cancels it; stopping that task does. Not a PluginOS issue.
- **Doctor labels:** doctor reports the desktop apps' servers as "started by Claude Code". Cosmetic, minor (deferred).
- **requires_confirm works:** `lint_styles` page scope on 1062 nodes returned `requires_confirm` with the node count before scanning.

