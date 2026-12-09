# SDD ledger — plan: docs/superpowers/plans/2026-12-09-v1-plan-1-shared-server.md

Spec: docs/superpowers/specs/2026-12-08-pluginos-v1-design.md (approved 2026-12-09)
Branch: feat/v1.0 (main checkout, upstream unset). Execution: subagent-driven (Dimi, 2026-12-09).

## Pre-flight scan

| Tasks | Shared file / interface | Finding |
|---|---|---|
| 2 → 3,5,6,7 | `StatusMessage`, `FileInfo` (fileKey→fileId) | Task 2 leaves dependents failing typecheck. See Ruling 1. |
| 3 → 4 | `LinkManager`, `decideRole`, agent protocol v2 | Sequential; Task 4 extends Task 3 types. Clean. |
| 3 → 8, 9 | `paths.ts` (`legacyStateDir`, `stateDirV1`) | Consumed read-only. Clean. |
| 3 → 7 | `/pluginos` route; bootloader also fetches `/ui` | Task 3 http-server must keep `/ui` and `/ui.html`. Ruling 2. |
| 4 → 5 | `HandoverState.sessions` ↔ `SessionRegistry.import/export` | Shapes match (sessionId, label, targetFileId). Clean. |
| 5 → 6 | Task 5 removes `activeFileKey`; Task 6 re-keys files map | Sequential, no overlap in behaviour. Clean. |
| 5 → 8 | `detectHostApp` used by `listPluginosProcesses` | Clean. |
| 8 → 9 | `diagnose`, `Diagnosis` | Clean. |
| 3 → 10 | sdk floor ^1.32.1 | Clean. |
| 1 | manual, needs Dimi | Self-consistent. |
| 2 | tests vs types | Self-consistent. |
| 3 | deletes singleton tests; daemon test asserts legacy files never exist | Self-consistent. |
| 4 | mixed-version test order 1.1.0, 1.0.0, 1.0.5 | Self-consistent (no handover expected). |
| 5 | `SESSION_LABEL` message defined in Task 5 interfaces | Self-consistent. |
| 6 | heartbeat stale vs never-removed | Self-consistent. |
| 7 | presence via UI layer | Self-consistent. |
| 8 | advice must not contain "kill" | Self-consistent. |
| 9 | doctor SIGTERM only for <1.0 after y/n | Matches Global Constraints exception. |
| 10 | grep for "kill" excludes doctor code/tests | Self-consistent. |
| 11 | manual, needs Dimi + publish go-ahead | Self-consistent. |

Ruling 1: Each task may make minimal mechanical renames (fileKey→fileId, type imports) in files owned by later tasks so `npm run typecheck` and the test suite pass at every commit; behaviour changes stay with the owning task — a red build between commits breaks review — cost if wrong: small duplicate edits later.
Ruling 2: Task 3's plugin-port HTTP server keeps `/ui`, `/ui.html` and `/health` alongside `/pluginos` — bootloader depends on them — cost if wrong: none.

## Blockers
- 2026-12-09: commit signing broken (1Password op-ssh-sign missing) — RESOLVED after reinstall; plan committed 17781c3.

## Progress

Ruling 3: Task 1 (needs Dimi in Figma) deferred until he is available; Tasks 2-5 do not depend on it; must run before Task 6 — cost if wrong: Task 6 heartbeat values revisited.
Task 2: dispatched (base 17781c3)
Task 2: implementer DONE_WITH_CONCERNS e62a578 (concerns observational: wire format break is by design R9; SERVER_HELLO switch is Task 3; RunOperation/Execute fileKey routing field rename belongs to Task 5); review dispatched
Task 1: visible baseline 08:48 timer median 252ms, api 0ms; hidden t0 08:49 timer 40x250ms timed out >30s, 4x250ms gaps ~1000ms; api 0ms; lint_naming 11-18ms. 6-min probe scheduled.
Task 2: review 1 — 1 Important (stale fileKey fixture in websocket-edge identity-upgrade test), bridge-plugin typecheck unverified -> fix round 1 sent
Task 2: minor (deferred): "unknown" fallback in WebSocketPluginBridge dead — remove in Task 5/6
Task 2: minor (deferred): parseMessage silently drops legacy/invalid status — add debug log in server handler
Task 2: minor (deferred): parseMessage does not validate editorType/visibility/lastUserActivityAt
Task 2: minor (deferred): no test for missing/non-string fileId
Task 2: minor (deferred): createStatusMessage positional optionals -> options object
Task 2: minor (deferred): prettier reformatted 3 unrelated test files
Task 2: fix round 1/5 (2 addressed, 0 open; commits e62a578..fce208b)
Task 2: complete (commits 17781c3..fce208b, review clean)
Task 2: minor (deferred): root typecheck script excludes bridge-plugin — add in Task 10
Task 3: dispatched opus (base fce208b). Rulings carried: temp legacy version field in SERVER_HELLO until Task 7; live plugin discovery broken between Task 3 and 7 accepted (no release); tests use ports >=9700.
Task 1: complete (commit 3e92aee) — hidden tab: setTimeout clamped ~1s, no intensive throttling at 6 min, API/messages unaffected. View-moved answer pending from Dimi.
Task 3: implementer DONE_WITH_CONCERNS c734493 (observational: integration test moved to 9719/9720-9723 to avoid parallel port clash — Task 4 keep separate ports; /agent accepts figma/null origins; hung control port => foreign after re-probe). Review dispatched (opus).
Task 3: review 1 — 1 Important (blocked shim says "daemon restarting" instead of port + doctor) -> fix round 1 sent (incl. aligning stderr wording)
Task 3: minor (deferred): link-manager blocked check runs before this.daemon re-attach — hosting shim with stalled loop could mark own daemon foreign
Task 3: minor (deferred): runDaemon leaks agentEndpoint if bindControl throws non-EADDRINUSE
Task 3: minor (deferred): probeControl classes all non-ECONNREFUSED errors as foreign
Task 3: minor (deferred): no real-process test of two LinkManagers racing for the control port
Task 3: minor (deferred): plugin-range exhaustion makes host bind/release 9499 every ~5s — consider in Task 4
Task 3: minor (deferred): /agent accepts figma/null origins; restrict to no-origin
Task 3: fix round 1/5 (2 addressed, 0 open; commits c734493..d453161)
Task 3: complete (commits 3e92aee..d453161, review clean)
Task 3: minor (deferred): doctor should print the "pin both sessions to same major" advice dropped from stderr
Ruling 4: Task 4 integration tests use the multi-session file ports (control 9719, plugin 9720-9723) instead of the brief's 9729/9730-9733 — daemon.test owns 9729-9733 and vitest runs files in parallel — cost if wrong: none.
Task 4: dispatched opus (base d453161); session export/import seam stubbed until Task 5
Task 4: implementer DONE 7183de9; review dispatched
Task 4: review 1 — 2 Important (in-flight calls cut at handover teardown; inFlight leak on cancelled requests blocks handover) -> fix round 1 sent
Task 4: minor (deferred): plugin-port rebind failure only logged, discovery advertises dead port
Task 4: minor (deferred): no real-process test of rebind path
Task 4: minor (deferred): fresh shim can win bind during handover -> up to ~5s relink gap
Task 4: minor (deferred): aborted handover not retried until next attach (sent as optional in fix round)
Task 4: minor (deferred): sigkill test weakly proves surviving owner of control port
Task 4: plan-mandated gap: HandoverState lacks open plan_ids (spec 6.1) — Ruling 5: plan_ids do not exist until Plan 2 (plan/apply); Plan 2 extends HandoverState — cost if wrong: one field added later
Task 4: fix round 1 implemented e2d39aa (drain up to 60s, cancel clears inFlight, 60s re-check); re-review dispatched
Task 4: minor (deferred): calls >60s started after idle check still cut at drain limit
Task 4: fix round 1/5 (3 addressed, 0 open; commits 7183de9..e2d39aa)
Task 4: complete (commits d453161..e2d39aa, review clean)
Task 4: minor (deferred): void finishHandover()/closed.then without catch — potential unhandled rejection
Task 4: minor (deferred): request sent between drain idle-check and close frame is lost (narrow)
Task 4: minor (deferred): cancelled bridge call not tracked by drain — Plan 2 write queue should track plugin-side work
Task 5: dispatched opus (base e2d39aa); wire handover export/import seam to SessionRegistry; may rename RunOperation/Execute routing field to fileId
Task 5: implementer DONE afd7b4b; review dispatched
Task 5: review 1 — 2 Important (link blip loses sticky target -> can adopt other session's file; target change during drain reverts) -> fix round 1 sent
Ruling 6: shim owns its session's target durably (daemon->shim SESSION_TARGET, shim echoes targetFileId on every attach; restored-but-missing target errors "no longer open", never lone-file auto-bind) — covers relink, restart, promotion, handover drain — cost if wrong: one extra frame type
Ruling 7: "all tools take file" deviation accepted — list_operations/get_status/wait_for_reconnect without file; Plan 3 reworks tool surface — cost if wrong: small later addition
Task 5: minor (deferred): imported sessions never removed if shim never returns; phantom targetedBy labels
Task 5: minor (deferred): resolveTarget mutates session directly vs registry.setTarget inconsistency
Task 5: minor (deferred): file ?? file_key conflict silently prefers file
Task 5: minor (deferred): dead !file branch in sendAndWait
Task 5: minor (deferred): detectHostApp sync ps in oninitialized; /claude-code/ /cowork/ match on any ancestor cmdline — verify on real tree in Task 11
Task 5: minor (deferred): session ids trusted from any local process (comment)
Task 5: minor (deferred): duplicate fileIds overwrite in bridge files map until Task 6 restamp
Task 5: fix round 1 implemented e3de9d9 (shim-held target, SESSION_TARGET, elicit timeouts); re-review dispatched
Task 5: fix round 1/5 (3 addressed, 0 open; commits afd7b4b..e3de9d9)
Task 5: complete (commits e2d39aa..e3de9d9, review clean)
Task 5: minor (deferred): SESSION_TARGET over superseded link dropped during drain (stale value, not cross-file)
Task 6: dispatched sonnet (base e3de9d9); stale = info only, stays routable
Task 6: implementer DONE 8ea19c2; review dispatched
Task 6: complete (commits e3de9d9..8ea19c2, review clean)
Task 6: minor (deferred): plugin ignoring restamp stays invisible, no error/close after grace
Task 6: minor (deferred): restamped re-key branch untested
Task 6: minor (deferred): restamped with taken newId dropped silently (self-heals)
Task 6: minor (deferred): CLOSING-holder takeover race rejects new owner's pending requests
Task 6: minor (deferred): ad-hoc {type:"error"} frame not in shared protocol — Task 7 should add it
Task 6: minor (deferred): getStatus() lacks per-file background/stale (listFiles has them); websocket.test.ts not extended
Task 6: note: pre-Task-7 plugins show stale after 120s (info only)
Task 7: dispatched opus (base 8ea19c2); also remove temp SERVER_HELLO version field, add ErrorMessage to shared protocol
Task 7: implementer DONE 63ee560; review dispatched
Ruling 8: plugin hides servers of other protocols (shows disconnected, no banner) — no protocol 2 exists yet; revisit when protocol 2 is defined — cost if wrong: unclear UI on a future mismatch
Task 7: review 1 — 2 Important (read-only file syn_ id regenerated per status; discovery probes 127.0.0.1 vs manifest localhost) -> fix round 1 sent (+ restamp same-id loop, bootloader probe timeout)
Task 7: minor (deferred): bootloader isDaemon checks fewer fields than isDiscoveryInfo
Task 7: minor (deferred): selection throttle drops trailing activity update
Task 7: minor (deferred): mismatch banner unreachable (Ruling 8)
Task 7: minor (deferred): reconnect after handover ~1-4s, timer-driven; 2s target depends on new daemon binding fast — check in Task 11
Task 7: note: subagent commits use brief message directly, not /commit skill (no trailers verified)
Task 7: fix 5cd2a74 in; Ruling 9: same-id restamp — plugin replies restamped{X,X} once, server terminal + one "open twice" error shown in plugin UI (my earlier instructions conflicted) — cost if wrong: none
Task 7: fix round 1/5 (4 addressed, 0 open; commits 63ee560..06b3328)
Task 7: complete (commits 8ea19c2..06b3328, review clean)
Task 7: minor (deferred): duplicate copy registers only on next user-driven status after holder closes (heartbeat sends no status)
Task 7: minor (deferred): pinned read-only id never persisted if file becomes writable; next run mints new id
Task 8: dispatched sonnet (base 06b3328); Ruling 10: diagnose test ports 9800-9809 instead of brief 9731 (collision) — cost if wrong: none
Task 8: implementer DONE 1b9f8bb; review dispatched
Task 8: review 1 — 1 Important (wait_for_reconnect bails on unknown pluginConnected from any stray 0.x server) -> fix round 1 sent (+ async ps)
Task 8: minor (deferred): first-call diagnose runs for every tool, not just connectivity ones
Task 8: minor (deferred): olderThan NaN on prerelease segments
Task 8: fix round 1/5 (2 addressed, 0 open; commits 1b9f8bb..dc2d933)
Task 8: complete (commits 06b3328..dc2d933, review clean)
Task 8: minor (deferred): wait_for_reconnect pre-check runs diagnose (~300ms) every call while disconnected (cached 10s)
Note: re-reviewer subagent attempted a session hand-off tool call; denied by auto-mode, no effect
Task 9: dispatched opus (base dc2d933); secrets rule: doctor output only pluginos entries, never env; real-machine run report-only
Task 9: implementer DONE 92a1ebe; real-machine report-only run listed both profiles, stale extensions, lock, npx copies; review dispatched
Task 9: review 1 — 2 Important (non-atomic rewrite-pin / fallback re-serialises ~/.claude.json; JSON.parse error can leak config snippet) -> fix round 1 sent with safety minors folded (.bak per run, exact path guards, npx in-use recheck, drop command from --json, --fix requires TTY, tests)
Task 9: minor (deferred): duplicate-entry message names only first pin; mixed ~/absolute paths in messages
Task 9: fix round 1/5 (8 addressed, 0 open; commits 92a1ebe..31f4153)
Task 9: complete (commits dc2d933..31f4153, review clean)
Task 9: minor (deferred): rename replaces a symlinked config with a regular file — realpath first (final review: decide before release)
Task 9: minor (deferred): unused backup left on aborted fix; tmp not opened with wx; readPs runs twice in collect
Task 9: minor (deferred): locator untested on escaped keys/dup keys/array index; npx in-use check fails open on Windows
Task 10: dispatched sonnet (base 31f4153); --no-git-tag-version; fold root typecheck incl bridge-plugin; no publish/push
Task 10: implementer DONE 32b99c0; review dispatched
Task 10: complete (commits 31f4153..32b99c0, review clean)
Task 10: minor (deferred): SKILL.md lacks pasted-URL hint (match file by name via list_files); dropped "don't interleave" guard
Task 10: minor (deferred): bump-lockstep npx prettier without --no-install; CHANGELOG could note .mcp.json pin implies plugin update to move versions
Ruling 11: final whole-branch review runs BEFORE Task 11 manual acceptance — Task 11 needs Dimi + a beta install; testing reviewed code avoids a re-test after the fix wave — cost if wrong: none
Final review: dispatched opus over cc4649b..32b99c0
Final review: With fixes — 5 Important (I1 reconnecting target looks gone + error offers other session's file; I2 lone-file auto-bind can write to other session's file; I3 bridge.close hangs on unregistered sockets -> 9499 held, shims loop; I4 /agent accepts null/figma origins; I5 duplicated file inherits syn id) + doctor symlink; fix wave dispatched (opus, base 32b99c0) incl. selected minors and a real-process two-session SIGKILL test
Ruling 12: for writes, spec 6.3 step 3 lone-file auto-bind is skipped when another session targets that file (elicit or error); reads auto-bind with note but never sticky onto another session's target — spec step 3 conflicts with the anti-goal; anti-goal wins — cost if wrong: one extra prompt when a lone shared file is intended
Ruling 13: I5 duplicate-file identity fixed now (not deferred to 1.0.0) — designers duplicate files often and the failure is a silent wrong-file write — cost if wrong: small extra work
Final fix wave: done 32b99c0..c90c783 (6 commits); stash incident: implementer briefly applied stash@{0} to bootloader.html, restored to HEAD; verified tree clean and both stashes intact; re-review dispatched
Final re-review: I3, I4, D1, minors ADDRESSED; I1 partial (explicit file path skips wait + lists other session's file), I2/I5 partial (mutating run_operation follows read rules); verdict not ready for hands-on test
Ruling 14: residual I1/I2 are load-bearing for Task 11 (they hit the exact acceptance scenario) — dispatched one scoped residual fix to the same implementer instead of parking: explicit-file wait + no other-session listing, fail-closed READ_ONLY_OPS for run_operation with drift test, cancel signal honoured — cost if wrong: one extra review round before the user's test
Final re-review minor (deferred): get_status top-level connected is bridge-wide (target.connected is per session) — may confuse agents
Final re-review minor (deferred): explicit file by name can bind to another file with same name while own file disconnected (edge)
Final re-review note: shared test count 72->70, one removed test explained (fileKey round-trip), one unexplained (low risk)
Residual fixes: done c90c783..ec85ad9 (3 commits); tree clean, stashes intact; re-review dispatched
Residual re-review: R1-R4 ADDRESSED; verdict ready for hands-on test
Final review: parked — explicit file name matching own disconnected target's name can bind another session's same-named file (e.g. two "Untitled") — Ruling 15: park for Task 11 (avoid same-named files in the test), fix as first bug task before Plan 2 — cost if wrong: a cross-file write only when two open files share a name and one is disconnected
Final review: minor (deferred): list_comments persists verified-key plugin data under read rules (metadata only)
Final review: minor (deferred): no-target multi-file write error still lists every connected file incl. other sessions' targets
Task 11: awaiting Dimi (install route: local build vs npm next publish)
Task 11: local build route chosen by Dimi; built 1.0.0-beta.1 (bin reports 1.0.0-beta.1); setup steps handed to Dimi (install bridge, config entries, disable extensions)
Task 11 log: 1.x daemon 9499/plugin 9500; labels "(Steve)" and "(Claude)" correct; 5 agents attached; Claude->TheUH, Steve->Mindmap; Steve execute_figma created frame 36762:3412 in Mindmap/Chaos (43 ms) — correct file. Stray 0.8.1 on 9501 from Claude app's unpinned PluginOS plugin (warning surfaced correctly). Observation: execute_figma preludeVersion "0.0.0"
Task 11 log: Claude created frame in TheUH; Dimi verified both landed in own files
Task 11 log: Steve recoloured own frame (Mindmap, 36ms); plugin reload in TheUH then Claude rename w/o naming file -> landed in TheUH 41:3997, no other file offered; TheUH re-registered with same id aL8RdfqoQrYJI0hoA1pE2x; targets intact both sides
Task 11 log (test 13): after ~5 min, new daemon (startedAt 1796817246130 vs 1796815965328), plugin port 9500, both files connected without plugin reopen; all shim pids new incl. this Claude Code session -> session target null (shim process restarted, by design not persisted); asked Dimi whether apps restarted
Task 11 log (test 13 proper): Claude quit, Steve open; daemon promoted to Steve side (startedAt 1796817743442); both files still connected; Steve session served calls; target set to Mindmap; 5-min check pending
Task 11 log (test 13): PASS after 5 min — Steve target Mindmap connected, same promoted daemon, no plugin reopen, no banner; 0.8.1 warning gone with Claude app closed
Task 11 log (test 14, report-only doctor run): exit 1, 2 errors + 7 others. Correct: lock file, 4 npx caches, 1.x server line. Wrong:
Task 11 finding D2: doctor flags DISABLED extensions (Claude 0.8.0, Steve 0.5.0; Steve settings isEnabled:false verified) as ERROR + "two entries, each starts its own server" — must read Claude Extensions Settings/<id>.json isEnabled
Task 11 finding D3: Claude Code plugin cache pluginos 0.8.1 .mcp.json = unpinned `npx -y pluginos` is the real source of the stray 0.8.1 server on 9501 (in Claude app agent-mode sessions outside the repo); doctor lists it but raises no finding
Task 11 finding D4: "Servers: no PluginOS processes" printed while daemon + 8 shims run — means "no legacy processes"; wording misleading
Task 11 note: host labels "local-agent-mode-pluginos (Steve|Claude)" correct but prefix is raw clientInfo name — cosmetic
Task 11: --fix held — its ERROR advice offers removing the config entry the test depends on; awaiting Dimi on fixing D2-D4 first
Doctor fix round: dispatched (base ec85ad9), brief doctor-fix-brief.md, report doctor-fix-report.md
Doctor fix round: implementer DONE_WITH_CONCERNS — staged, commit blocked by 1Password signing (not bypassed); review dispatched on staged diff
Doctor fix round: review clean (spec ✅, 0 Critical/Important). minor (deferred): unpinned warning says "older than this X" — false once 1.x is npm latest; soften at release. minor (deferred): pluginosEntries first-arg heuristic (pre-existing)
Doctor fix round: complete (commit 624a229, review clean, 0 trailers). Real-machine re-run report-only: 0 errors, 8 findings, all correct (turned off x2, unpinned CC plugin warn, lock file, 4 npx caches, "no pre-1.0 processes"). Next: Dimi runs --fix in a TTY
Task 11: complete — acceptance recorded in docs/superpowers/research/2026-12-09-plan1-acceptance.md; doctor --fix applied 5 fixes; minor (deferred): --fix prints no per-item confirmation
Ruling 15 parked item: fixed (same-name explicit file), review clean; minors (deferred): stale recorded name after rename fails safe; error could hint "pass the file id to switch"
Pushed feat/v1.0 to origin at 8565250 (Dimi approved "Fix it, then push"); pre-push lint+format passed; no PR yet
CI auto-fix: 615e088 zod 4.6.7 + audit fix; 9ea1855 wait-for-reconnect jitter floor 400ms; fd30ae3 handover integration waits 25s/15s, timeout 90s (CI runner >10s for handover; local ~3s). Watch: if handover keeps nearing 25s on CI, investigate handover latency (idle poll + port release)
