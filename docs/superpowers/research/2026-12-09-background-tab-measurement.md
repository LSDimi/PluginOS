# Background-tab measurement (Plan 1, Task 1) — 2026-12-09

Setup: Figma desktop, plugin 0.8.1 running in file "TheUH" (page "Templates"), connected to the 0.8.1 daemon on 9501. Probes ran through an extra `/agent` connection to that daemon (`execute_figma`, timeout 30 s). Dimi then switched to file "Mindmap" (plugin also opened there, on 9500) and kept working.

Probe: 40 (later 4) iterations of either `await setTimeout(250)` ("timer") or `await figma.getNodeByIdAsync(figma.root.id)` ("api"), recording gaps; plus `run_operation lint_naming {scope:"page"}`.

| When | Timer gap (median / max) | API gap | lint_naming | Connection |
|---|---|---|---|---|
| Visible, 08:48 | 252 / 253 ms | 0 ms | 18 ms | ok |
| Hidden ~1 min, 08:49 | 40×250 ms timed out (> 30 s); 4×: 1000 / 1055 ms | 0 ms | 11 ms | ok |
| Hidden ~6 min, 08:56 | 1000 / 1000 ms | 0 ms | 23 ms | ok |

## Conclusions

1. In a background file tab, `setTimeout` inside the plugin is clamped to ~1 s per call immediately. No further (1-per-minute "intensive") throttling appeared after 6 minutes.
2. Figma API calls and server↔plugin messages are not slowed: API awaits take 0 ms, operations complete in milliseconds, the WebSocket stays connected and responsive.
3. Therefore spec 6.2 holds: agents can work in a background file. Any plugin code path that yields or waits must use API/message round-trips, never `setTimeout`. Plan 3's budgeted scans must yield through a message or API await. Heartbeat: server-driven ping answered by the UI layer is safe (message-driven), and a 120 s stale threshold is generous given no intensive throttling was observed.
4. The 0.8.1 `execute_figma` probe with 40 timer awaits hit the 30 s cliff — exactly the failure mode users would see with timer-based code in background files today.

Open: whether Dimi's view, page or selection moved during the probes (asked; to be recorded).
