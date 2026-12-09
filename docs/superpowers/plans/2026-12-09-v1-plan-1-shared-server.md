# PluginOS 1.0 — Plan 1: One shared server for every session

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Any number of PluginOS sessions (Claude, Steve, Claude Code) on any 1.x package version share one daemon, each with its own target file, while pre-1.0 servers on the same machine are ignored and harmless; `pluginos doctor` explains and repairs the machine.

**Architecture:** The daemon role becomes "whoever has bound the control port 127.0.0.1:9499"; the lockfile / pid-file / takeover / exact-version machinery in `singleton/` and `role.ts` is deleted. Shims attach over WebSocket `/agent` on the control port when the daemon speaks the same integer protocol, and hand over to newer package versions without closing stdio. The plugin discovers the daemon through `GET /pluginos` on 9500-9510, checks the protocol number (not semver), and each file connects with a stable file id; the server keeps a per-session target instead of one shared `activeFileKey`.

**Tech Stack:** TypeScript (strict), Node ≥ 20, `ws`, `@modelcontextprotocol/sdk` ^1.32.1, Vitest (+ happy-dom for plugin UI), webpack (plugin), tsup (server).

**Spec:** `docs/superpowers/specs/2026-12-08-pluginos-v1-design.md` (sections 2, 3, 6.1-6.3, 6.6, 6.11, 6.13, 7 tests 1-6 and 10-14). Read it before starting.

## Roadmap (1.0 is five plans; this is Plan 1)

1. **Shared server** (this plan) — spec 6.1, 6.2, 6.3, 6.6, 6.11, 6.13. Ends with `1.0.0-beta.1` for dogfooding.
2. **Safe writes** — 6.4 focus guard + `reveal`, 6.5 queue / plan / checkpoint / journal / revert, `lastEditedBy`, 6.12 panel rows.
3. **MCP surface + large files** — 6.7 (`registerTool`, outputSchema, annotations, instructions, progress, cancel, 48 KB cap, categories-first), 6.8, `overview`, `screenshot`.
4. **New surfaces** — typings 1.143, 6.9 Draw / Motion / shaders / grid / slots / variables / docs / FigJam / Slides / Buzz, prelude helpers, reference guide.
5. **Recipes + release** — 6.10, final acceptance run, 1.0.0.

Each later plan is written when the previous one lands, against the code it produced.

## Global Constraints

- Protocol number: `PLUGINOS_PROTOCOL = 1`, exported from `packages/shared/src/protocol.ts`. Package versions never gate compatibility.
- Control port: `127.0.0.1:9499`, override `PLUGINOS_CONTROL_PORT`. Plugin ports: 9500-9510 (override `PLUGINOS_PORT_RANGE`, test-only).
- State dir: `join(PLUGINOS_STATE_DIR ?? ~/.pluginos, "v1")`. 1.x never reads, writes or deletes `~/.pluginos/server.pid`, `server.pid.lock` or `~/.pluginos/state.json` (only `doctor --fix` may delete them, after a y/n).
- 1.x never sends a signal to any process, except `doctor --fix` after a y/n.
- No tool result, hint, doc or error string tells an agent to kill a process. Remediation text points to `npx pluginos doctor`.
- Shim stdio never closes because of daemon changes (promotion, handover, idle exit).
- Daemon idle exit: 120 000 ms after the last shim detaches.
- Plugin heartbeat: file marked `stale` after 120 s without a pong; never auto-removed while the socket is open.
- File ids: `figma.fileKey` → `pluginos_verified_file_key` → `pluginos_synthetic_id` (`syn_` + 8 chars). An empty id is rejected; `"unknown"` never appears.
- Bridge plugin id stays `1626608701431483287`; install stays "import from manifest".
- Version lockstep and `bump-lockstep.cjs` remain the only way versions change; skill `SKILL.md` stays under 1150 tokens.
- Commits: use the `commit` skill, explicit file staging, no co-author lines; `docs/` files need `git add -f`. Never push to `main`.
- Test commands run from repo root: `cd /Users/dimi/Documents/Projects/PluginOS && npm test -w packages/<pkg> -- <path>`.

## Review Focus

1. **Port 9499 held by something that is not PluginOS** → shim does not crash, does not bind elsewhere; tools return an error naming the port and `pluginos doctor`. (Task 3, test `control port held by foreign server`.)
2. **The hosting shim's stdio closes while other sessions are attached** (a Desktop window closed, or a short-lived run) → daemon keeps serving the others; a survivor takes over only if the process actually exits. (Task 3, test `host stdio close lingers while agents attached`.)
3. **The targeted file closes or is renamed mid-session** → next call to that session errors with the list of open files (or follows the rename, since the id is stable); never silently re-routes a write. (Task 5, tests `target file gone` and `rename keeps target`.)
4. **A 0.8 server still owns port 9500 and answers `/state.json` and WS** → plugin skips it, connects to the 1.x daemon on another port; 0.8's sessions are untouched. (Task 7, test `ignores pre-1.0 servers`; Task 10 e2e.)
5. **Daemon dies with requests in flight** → those calls fail fast with a retryable "daemon restarting" error, the shim relinks to the promoted daemon, the plugin reconnects within one slow-poll interval (15 s). (Task 4, test `sigkill promotion`.)

---

### Task 1: Background-tab measurement (manual, needs Dimi ~2 min)

Confirms spec 6.2's assumptions before code depends on them. Uses the currently installed 0.8.1 plugin through the PluginOS MCP tools.

**Files:**
- Create: `docs/superpowers/research/2026-12-09-background-tab-measurement.md`

- [ ] **Step 1:** Ask Dimi to open two Figma files (A: any file with ≥ 3 pages; B: any) with the PluginOS plugin running in A, then confirm `get_status` shows A.
- [ ] **Step 2:** Run via `execute_figma` in A (timeout 30000) a loop of 40 iterations that each awaits `new Promise(r => setTimeout(r, 250))` and records `Date.now()`; return the gaps. Expected visible-tab baseline: gaps ≈ 250 ms.
- [ ] **Step 3:** Ask Dimi to switch to file B and keep working; after 10 s, run the same script plus a second variant that yields via `await figma.getNodeByIdAsync(figma.root.id)` instead of `setTimeout`. Then run the same pair again after 6 minutes in B.
- [ ] **Step 4:** Also record: does a `run_operation lint_naming {scope:"page"}` complete; did Dimi's view, page or selection move (ask him).
- [ ] **Step 5:** Write the measurements and the conclusion into the research file: which yield primitive stays fast when hidden, and whether heartbeat gaps > 60 s occur. If `setTimeout` is throttled and the API-call yield is not, Plan 3's scans must yield through API/message round-trips (spec 6.2). If both are throttled, stop and report to Dimi before Task 6.
- [ ] **Step 6:** Commit the research file.

---

### Task 2: Shared protocol v1

**Files:**
- Modify: `packages/shared/src/protocol.ts`, `packages/shared/src/bridge.ts`
- Test: `packages/shared/src/__tests__/protocol-v1.test.ts`

**Interfaces:**
- Produces (all exported from `@pluginos/shared` index):
  - `PLUGINOS_PROTOCOL = 1`, `PLUGINOS_PRODUCT = "pluginos"`
  - `interface DiscoveryInfo { product: "pluginos"; protocol: number; role: "daemon" | "handover"; packageVersion: string; startedAt: number; pluginPort: number | null; controlPort: number }`
  - `interface ServerHello { type: "SERVER_HELLO"; protocol: number; packageVersion: string }`
  - `interface StatusMessage { type: "status"; fileId: string; fileName: string; currentPage: string; editorType: "figma" | "figjam" | "slides" | "buzz" | "dev"; visibility: "visible" | "hidden"; lastUserActivityAt: number; rest_configured?: boolean }` (replaces the old shape; `fileKey` field removed)
  - `interface RestampMessage { type: "restamp"; reason: "duplicate_id" }` (server → plugin) and `interface RestampedMessage { type: "restamped"; oldId: string; newId: string }` (plugin → server)
  - `interface PingMessage { type: "ping"; t: number }`, `interface PongMessage { type: "pong"; t: number }`
  - `ServerToPluginMessage` / `PluginToServerMessage` unions extended; `parseMessage` accepts the new types and rejects a `status` with empty `fileId`.
  - `isDiscoveryInfo(x: unknown): x is DiscoveryInfo`
  - `FileInfo` (bridge.ts) becomes `{ fileId; fileName; currentPage; editorType; background: boolean; stale: boolean; lastUserActivityAt: number; targetedBy: string[] }`.
  - `IPluginBridge.sendAndWait(message, timeout?, fileId?)` keeps its signature (parameter renamed `fileId`).

- [ ] **Step 1: Write failing tests** in `protocol-v1.test.ts`:
  - `parseMessage` round-trips `ServerHello`, `StatusMessage`, `RestampMessage`, `RestampedMessage`, `PingMessage`, `PongMessage`.
  - `parseMessage(JSON.stringify({type:"status", fileId:"", fileName:"A", currentPage:"P", editorType:"figma", visibility:"visible", lastUserActivityAt:1}))` returns `null`.
  - `isDiscoveryInfo({product:"pluginos", protocol:1, role:"daemon", packageVersion:"1.0.0", startedAt:1, pluginPort:9500, controlPort:9499})` is `true`; with `product:"other"` or missing `protocol` is `false`; an 0.8 `state.json` body `{version:1, pid:1, port:9500, serverVersion:"0.8.1"}` is `false`.
- [ ] **Step 2:** Run `npm test -w packages/shared -- src/__tests__/protocol-v1.test.ts` → FAIL (exports missing).
- [ ] **Step 3:** Implement the types and functions above in `protocol.ts` / `bridge.ts`.
- [ ] **Step 4:** Run the shared tests → PASS. Run `npm run build:shared && npm run typecheck` and record which mcp-server / bridge-plugin files now fail to compile (expected: users of `fileKey` in `StatusMessage` / `FileInfo`). Do not fix them here; Tasks 5 and 7 own them. Typecheck must pass for `packages/shared` itself.
- [ ] **Step 5:** Commit (`feat(shared): add protocol v1 messages and discovery info`).

---

### Task 3: Control port, role decision, daemon split

Replaces `singleton/` and `role.ts`.

**Files:**
- Create: `packages/mcp-server/src/control/paths.ts`, `packages/mcp-server/src/control/control-port.ts`, `packages/mcp-server/src/version.ts`
- Rewrite: `packages/mcp-server/src/role.ts`, `packages/mcp-server/src/daemon.ts`, `packages/mcp-server/src/index.ts` (main flow), `packages/mcp-server/src/http-server.ts`, `packages/mcp-server/src/lifetime.ts` (default grace)
- Modify: `packages/mcp-server/src/agent/protocol.ts` (`AGENT_PROTOCOL_VERSION = 2`; `AgentHello` gains `protocol: number; packageVersion: string` (`sessionLabel?` stays optional; Task 5 sends it later); `DaemonHello` gains `protocol; packageVersion`)
- Delete: `packages/mcp-server/src/singleton/` (all files and tests)
- Test: `packages/mcp-server/src/control/__tests__/control-port.test.ts`, `packages/mcp-server/src/__tests__/role.test.ts` (rewrite), `packages/mcp-server/src/__tests__/daemon.test.ts` (rewrite), `packages/mcp-server/src/__tests__/lifetime.test.ts` (update default)

**Interfaces:**
- Consumes: `DiscoveryInfo`, `isDiscoveryInfo`, `PLUGINOS_PROTOCOL` (Task 2).
- Produces:
  - `version.ts`: `getPackageVersion(): string` — reads package.json once; honors `PLUGINOS_PACKAGE_VERSION_OVERRIDE` (test hook, documented as such).
  - `paths.ts`: `stateDirV1(): string`; `controlPortFromEnv(): number` (default 9499); `legacyStateDir(): string` (`~/.pluginos`, read-only use by diagnose/doctor).
  - `control-port.ts`: `probeControl(port: number, timeoutMs = 500): Promise<DiscoveryInfo | "foreign" | null>` (null = nothing listening; "foreign" = listening but not a valid `/pluginos`); `bindControl(port: number, server: http.Server): Promise<"bound" | "busy">`.
  - `role.ts`: `type RoleDecision = { mode: "attach"; port: number; info: DiscoveryInfo } | { mode: "host" } | { mode: "incompatible"; info: DiscoveryInfo } | { mode: "foreign"; port: number }`; `decideRole(opts: { controlPort: number; probe?: typeof probeControl }): Promise<RoleDecision>`.
  - `daemon.ts`: `interface DaemonOptions { controlPort: number; portRange: [number, number]; stateDir: string; graceMs?: number; onExpire?: () => void }`; `runDaemon(opts): Promise<DaemonHandle | { mode: "busy" }>` where `DaemonHandle { controlPort: number; pluginPort: number; bridge: IPluginBridge; agentEndpoint: AgentEndpoint; startedAt: number; close(): Promise<void> }`. The control HTTP server serves `GET /pluginos` and WS `/agent`; the plugin HTTP server (first free port in range) serves `GET /pluginos`, `/ui`, `/health` and WS `/`. `state.json` in `stateDirV1()` is written after both binds (informational only, for doctor) and removed on close.
  - `http-server.ts`: `createHttpServer(routes: { discovery: () => DiscoveryInfo; ui?: () => string }): http.Server`. `/state.json` route removed.
  - `LinkManager` (shim/link-manager.ts) deps change: `decideRole` returns the new `RoleDecision`; `"incompatible"` and `"foreign"` put the manager in a terminal `blocked` state exposing `blockedReason(): RoleDecision | null` (no daemon started, no retries except a 30 s background re-probe).

- [ ] **Step 1: Write failing tests:**
  - `control-port.test.ts`: `bindControl` twice on the same free port → `"bound"` then `"busy"`; after closing the first server, a third bind → `"bound"`. `probeControl` against a plain HTTP server returning 404 → `"foreign"`; against nothing → `null`; against a server returning a valid `DiscoveryInfo` → that object.
  - `role.test.ts`: probe stub returning `DiscoveryInfo` with `protocol: 1` and `packageVersion: "1.3.0"` while `getPackageVersion()` is `"1.0.0"` → `{mode:"attach"}`; with `protocol: 2` → `{mode:"incompatible"}`; `"foreign"` → `{mode:"foreign"}`; `null` → `{mode:"host"}`.
  - `daemon.test.ts`: `runDaemon` with `PLUGINOS_STATE_DIR` = temp dir and `portRange` [9730, 9733], `controlPort` 9729 → `GET http://127.0.0.1:9729/pluginos` and `GET http://127.0.0.1:<pluginPort>/pluginos` both return `{product:"pluginos", protocol:1, role:"daemon"}`; a second `runDaemon` on the same control port → `{mode:"busy"}`; `<tmp>/v1/state.json` exists while running; `<tmp>/server.pid` and `<tmp>/state.json` never exist.
  - `daemon.test.ts`, test `control port held by foreign server`: start a 404 HTTP server on 9729, then run a shim via `LinkManager` → `blockedReason()` is `{mode:"foreign", port:9729}`; no plugin port in range is bound.
  - `daemon.test.ts`, test `host stdio close lingers while agents attached`: host daemon + one attached agent; call `manager.handleStdioClosed()` on the host → returns `"linger"`; the attached agent's `get_status` still answers; after the agent detaches and `graceMs` (set 200 ms) passes, `onExpire` fires.
  - `lifetime.test.ts`: default `graceMs` is `120_000`.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- src/control src/__tests__/role.test.ts src/__tests__/daemon.test.ts src/__tests__/lifetime.test.ts` → FAIL.
- [ ] **Step 3:** Implement `version.ts`, `paths.ts`, `control-port.ts`, new `role.ts`, the split `daemon.ts`, new `http-server.ts` signature, `LinkManager` blocked state, agent protocol v2 fields; rewire `index.ts` main to `decideRole({controlPort: controlPortFromEnv()})` and `runDaemon({controlPort, portRange, stateDir: stateDirV1()})`. `WebSocketPluginBridge` reads its version from `getPackageVersion()` and sends the Task 2 `ServerHello`. Delete `singleton/` and its imports.
- [ ] **Step 4:** Run the Step 2 command → PASS. Run `npm test -w packages/mcp-server` and fix tests that referenced `singleton/` or `/state.json` (delete obsolete ones: `http-state-endpoint`, singleton tests). Show full output.
- [ ] **Step 5:** Commit (`feat(mcp-server)!: control-port daemon role, drop pid/lock singleton`).

---

### Task 4: Mixed-version sharing, promotion and handover

**Files:**
- Modify: `packages/mcp-server/src/agent/protocol.ts`, `packages/mcp-server/src/agent/daemon-endpoint.ts`, `packages/mcp-server/src/shim/link-manager.ts`, `packages/mcp-server/src/daemon.ts`
- Create: `packages/mcp-server/src/control/handover.ts`
- Test: `packages/mcp-server/src/__tests__/multi-session.integration.test.ts` (extend), `packages/mcp-server/src/control/__tests__/handover.test.ts`

**Interfaces:**
- Consumes: Task 3 `runDaemon`, `decideRole`, `LinkManager`, `getPackageVersion`.
- Produces:
  - Agent messages: `HandoverOffer { type: "HANDOVER_OFFER" }` (daemon → newest shim), `HandoverState { type: "HANDOVER_STATE"; sessions: Array<{ sessionId: string; label: string; targetFileId: string | null }> }`, `HandoverDone { type: "HANDOVER_DONE" }`.
  - `handover.ts`: `compareVersions(a: string, b: string): -1 | 0 | 1` (semver incl. prerelease); `shouldHandOver(daemonVersion: string, shimVersion: string): boolean` (true only if shim is strictly newer); `class HandoverCoordinator { constructor(deps: { isIdle(): boolean; exportState(): HandoverState["sessions"]; closeListeners(): Promise<void>; rebind(): Promise<void> }); offerTo(agentSocket): Promise<"done" | "aborted"> }` — waits until `isIdle()` (poll 250 ms, give up after 60 s), sends offer, on the shim's `HANDOVER_STATE` ack closes listeners; if the new daemon's `/pluginos` does not answer within 3 s, calls `rebind()` and stays daemon.
  - Shim side: on `HANDOVER_OFFER`, `LinkManager` starts `runDaemon` once the control port frees (retry 100 ms × 50), imports the state (Task 5 consumes it via `SessionRegistry.import`), and sends `tools/list_changed` to its client.

- [ ] **Step 1: Write failing tests:**
  - `handover.test.ts`: `compareVersions("1.0.0-beta.2","1.0.0") === -1`; `shouldHandOver("1.0.0","1.0.1") === true`; `shouldHandOver("1.1.0","1.0.9") === false`; coordinator with `isIdle` false for 500 ms then true → offer sent after idle; with a failing new daemon → `rebind` called and result `"aborted"`.
  - `multi-session.integration.test.ts`, test `three mixed versions share one daemon`: spawn three sessions in order with `PLUGINOS_PACKAGE_VERSION_OVERRIDE` `1.1.0`, `1.0.0`, `1.0.5` (daemon is the newest, so no handover) then verify `get_status.attachedAgents === 3` and exactly one listener in the port range plus 9729 (`PLUGINOS_CONTROL_PORT=9729`, `PLUGINOS_PORT_RANGE=9730-9733`).
  - test `newer patch triggers handover without closing stdio`: sessions on `1.0.0` and `1.0.0`, then a third on `1.0.1` → within 10 s `/pluginos` reports `packageVersion: "1.0.1"`; all three `StdioClientTransport`s still open (no `onclose` fired); each session's `get_status` answers; the two 1.0.0 clients each received `notifications/tools/list_changed`.
  - test `sigkill promotion`: kill the hosting process with `SIGKILL` → within 2 s another session's `get_status` answers and 9729 is bound by a surviving pid; a `get_status` issued during the gap returns either a result or an `isError` "daemon restarting" result, never a transport close.
  - test `legacy server and pid file are ignored`: before any session starts, run a fake 0.8 server on 9730 answering `/state.json` `{version:1, pid:<its pid>, port:9730, serverVersion:"0.8.1"}` and write `<PLUGINOS_STATE_DIR>/server.pid` with that pid → two 1.x sessions share one daemon on another port in range; the fake server is still alive at the end; `<PLUGINOS_STATE_DIR>/server.pid` is unchanged.
  - test `incompatible protocol is blocked, not competing`: start a fake daemon on 9729 answering `protocol: 2` → a 1.x session's `get_status` returns `isError` with text containing `protocol 2` and `npx pluginos doctor`, and no port in 9730-9733 is bound.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- src/control/__tests__/handover.test.ts src/__tests__/multi-session.integration.test.ts` → FAIL.
- [ ] **Step 3:** Implement `handover.ts`, endpoint handling of the new agent messages (daemon offers handover to the newest attached shim when `shouldHandOver`), and the LinkManager side. Promotion after crash reuses Task 3's decide loop (control port frees on death).
- [ ] **Step 4:** Run the Step 2 command → PASS, then the full mcp-server suite. Show full output.
- [ ] **Step 5:** Commit (`feat(mcp-server): share daemon across 1.x versions with idle handover`).

---

### Task 5: Sessions and per-session file targets

**Files:**
- Create: `packages/mcp-server/src/sessions/session-registry.ts`, `packages/mcp-server/src/sessions/host-app.ts`
- Rewrite: `packages/mcp-server/src/targeting.ts`
- Modify: `packages/mcp-server/src/server.ts` (`createPluginOSServer` signature; `list_files`, `run_operation`, `execute_figma`, `get_status` handlers), `packages/mcp-server/src/agent/daemon-endpoint.ts` (one session per attached agent), `packages/mcp-server/src/WebSocketPluginBridge.ts` (remove `activeFileKey`, `setActiveFile`, `getActiveFileKey`)
- Test: `packages/mcp-server/src/sessions/__tests__/session-registry.test.ts`, `packages/mcp-server/src/sessions/__tests__/host-app.test.ts`, `packages/mcp-server/src/__tests__/targeting.test.ts` (rewrite), `packages/mcp-server/src/__tests__/server-tools.test.ts` (update)

**Interfaces:**
- Consumes: `FileInfo` (Task 2), `HandoverState` (Task 4).
- Produces:
  - Agent message `SessionLabelUpdate { type: "SESSION_LABEL"; label: string }` (shim → daemon, sent once after the client's `initialize`, carrying `clientInfo.name`-based label and `clientSupportsElicitation`) — add `clientSupportsElicitation: boolean` to it.
  - `host-app.ts`: `detectHostApp(ancestry?: string[]): "Claude" | string | "Claude Code" | "Cowork" | "unknown"` — reads parent process command lines (`ps -o command= -p <ppid>` walking up to 6 levels on macOS/Linux; returns `"unknown"` on Windows or failure). A `--user-data-dir=<path>` argument yields the basename of `<path>` (e.g. `"Steve"`). `sessionLabel(clientName: string | undefined, hostApp: string, override = process.env.PLUGINOS_SESSION_LABEL): string` → e.g. `"Claude (Steve)"`, `"Claude Code"`.
  - `session-registry.ts`: `interface Session { id: string; label: string; targetFileId: string | null; clientSupportsElicitation: boolean }`; `class SessionRegistry { create(label: string): Session; get(id): Session | undefined; remove(id): void; setTarget(id, fileId: string | null): void; targetsOf(fileId): string[] /* labels */; export(): HandoverState["sessions"]; import(sessions): void }`.
  - `targeting.ts`: `type TargetResult = { fileId: string; note?: string } | { needsChoice: FileInfo[] } | { error: string }`; `resolveTarget(files: FileInfo[], requested: string | undefined, session: Session, kind: "read" | "write"): TargetResult` implementing spec 6.3 steps 1-4 (`needsChoice` only when `session.clientSupportsElicitation`; reads without it pick max `lastUserActivityAt` with `note`; writes without it → `error` listing file names).
  - `server.ts`: `createPluginOSServer(bridge: IPluginBridge, session: Session, registry: SessionRegistry, opts?: ServerOptions): McpServer`. All tools take `file?: string` (id or name); `file_key` is accepted as a deprecated alias. `list_files` input `{ use?: string }` sets the sticky target and returns `{ files: FileInfo[], target: string | null }`. On `needsChoice`, the handler calls `server.server.elicitInput` with an enum of file names; a decline/cancel returns an `isError` result listing files. `execute_figma` is `"write"`; `run_operation` uses `"read"` for now (Plan 2 adds per-op kinds).

- [ ] **Step 1: Write failing tests:**
  - `host-app.test.ts`: ancestry `["/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@0.8.0", "/Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/Users/x/Library/Application Support/Steve"]` → `"Steve"`; `["/Applications/Claude.app/Contents/MacOS/Claude"]` → `"Claude"`; a path containing `/claude-code/` and `claude.app/Contents/MacOS/claude` → `"Claude Code"`; `sessionLabel("claude-ai","Steve")` → `"Claude (Steve)"`; override env wins.
  - `targeting.test.ts`: two files A (lastUserActivityAt 200) and B (100): explicit `"b"` (name, case-insensitive) → B; sticky target A with no request → A; one file only → that file and session target becomes sticky; two files, no target, read, no elicitation → A with `note` containing `"A"`; same for write → `error` containing both names; with elicitation → `needsChoice` of length 2; request matching nothing → `error` listing names.
  - `targeting.test.ts`, test `target file gone`: session targets id `X`, files list lacks `X` → `error` containing `"no longer open"` and the open file names; never returns another file.
  - `targeting.test.ts`, test `rename keeps target`: session targets id `X`, file `X` now named "Renamed" → resolves to `X`.
  - `server-tools.test.ts`: two sessions on one bridge with mock files A and B: session 1 `list_files {use:"A"}`, session 2 `list_files {use:"B"}`; interleave 10 `execute_figma` calls from each → every message sent to the mock bridge for session 1 carries fileId A and for session 2 fileId B.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- src/sessions src/__tests__/targeting.test.ts src/__tests__/server-tools.test.ts` → FAIL.
- [ ] **Step 3:** Implement as specified. `AgentEndpoint` creates a `Session` per agent socket from `AgentHello.sessionLabel` (shim computes it with `detectHostApp` + MCP `clientInfo.name` after initialize; send a `SESSION_LABEL` update frame once known) and removes it on close. Capability `clientSupportsElicitation` comes from the client's initialize capabilities.
- [ ] **Step 4:** Run the Step 2 command → PASS, then full mcp-server suite.
- [ ] **Step 5:** Commit (`feat(mcp-server): per-session file targets and session labels`).

---

### Task 6: Bridge — files by id, duplicate re-stamp, heartbeat, background

**Files:**
- Modify: `packages/mcp-server/src/WebSocketPluginBridge.ts`
- Test: `packages/mcp-server/src/__tests__/websocket.test.ts` (extend), new `packages/mcp-server/src/__tests__/bridge-files.test.ts`

**Interfaces:**
- Consumes: Task 2 messages, Task 5 `SessionRegistry.targetsOf`.
- Produces: `WebSocketPluginBridge` constructor options gain `{ heartbeatMs?: number /* default 30_000 */; staleAfterMs?: number /* default 120_000 */; registry?: SessionRegistry }`; `listFiles(): FileInfo[]` (Task 2 shape, `targetedBy` from registry); `getStatus()` reports `connectedFiles`, and per-file `background` / `stale`.

- [ ] **Step 1: Write failing tests** in `bridge-files.test.ts` (mock plugin = `ws` client sending `status`):
  - two clients with distinct ids → `listFiles()` has 2 entries.
  - test `duplicate id restamps the newer file`: client 1 then client 2 send `fileId:"syn_dup"` → client 2 receives `{type:"restamp", reason:"duplicate_id"}`; after it replies `restamped` with `newId:"syn_new"` and a fresh status, `listFiles()` holds `syn_dup` and `syn_new`.
  - status with `fileId:""` → socket receives an error frame and is not added; no entry named `"unknown"` ever.
  - `visibility:"hidden"` → `FileInfo.background === true`.
  - with `heartbeatMs: 50, staleAfterMs: 200`, a client that never answers `ping` → after 300 ms `stale === true` and still listed; a `pong` clears `stale`.
  - `sendAndWait(msg, 1000, "unknown-id")` rejects with a message listing open file names.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- src/__tests__/bridge-files.test.ts src/__tests__/websocket.test.ts` → FAIL.
- [ ] **Step 3:** Implement: files map keyed by `fileId`; re-key on `restamped`; ping timer per socket; no `activeFileKey`.
- [ ] **Step 4:** Run Step 2 command → PASS; full mcp-server suite; `npm run typecheck`.
- [ ] **Step 5:** Commit (`feat(mcp-server): stable file ids, duplicate restamp, heartbeat`).

---

### Task 7: Plugin — discovery, protocol check, identity, presence

**Files:**
- Modify: `packages/bridge-plugin/src/discovery.ts`, `packages/bridge-plugin/src/ui-entry.ts` (scan, handleHello, socket handlers, ping/pong, visibility), `packages/bridge-plugin/src/bootloader.html` (inline discovery copy), `packages/bridge-plugin/src/ui/version-check.ts`, `packages/bridge-plugin/src/utils/file-identity.ts`, `packages/bridge-plugin/src/code.ts` (status emission, restamp, user activity)
- Test: `packages/bridge-plugin/src/__tests__/discovery.test.ts`, `__tests__/bootloader-discovery.test.ts`, `__tests__/ui/version-check.test.ts`, `__tests__/file-identity.test.ts`, new `__tests__/presence.test.ts`

**Interfaces:**
- Consumes: Task 2 `DiscoveryInfo`, `isDiscoveryInfo`, `ServerHello`, `StatusMessage`, restamp / ping messages.
- Produces:
  - `discovery.ts`: `fetchDiscovery(port: number): Promise<DiscoveryInfo | null>` (GET `/pluginos`, 300 ms timeout, `isDiscoveryInfo` and `protocol === PLUGINOS_PROTOCOL` required); `rankDaemons(c: Array<{port; info}>)` — `role:"daemon"` first, then newest `startedAt`.
  - `version-check.ts`: `isCompatibleProtocol(serverProtocol: number): boolean` replaces `isCompatible`; mismatch UI shows the server's `packageVersion` and `npx pluginos doctor`.
  - `file-identity.ts`: `resolveFileId(figma)` unchanged priority; new `restampFileId(figma): { oldId: string; newId: string }` (writes a fresh `syn_` id plus `pluginos_stamped_at` and `pluginos_stamped_name` root plugin data).
  - `code.ts`: `buildStatus(): StatusMessage` (editorType from `figma.editorType`, `lastUserActivityAt` updated on `selectionchange` and `currentpagechange`); UI reports `visibility` from `document.visibilityState` via a `visibility` message to code.ts, which re-sends status on change; answers `ping` with `pong` in the UI layer (no code.ts round-trip).

- [ ] **Step 1: Write failing tests:**
  - `discovery.test.ts`, test `ignores pre-1.0 servers`: mock fetch: 9500 answers `/state.json` 0.8 body and 404 on `/pluginos`; 9502 answers a valid v1 `DiscoveryInfo` → result contains only 9502.
  - `rankDaemons`: a `handover` entry newer than a `daemon` entry → `daemon` first.
  - `bootloader-discovery.test.ts`: the inline bootloader probe uses `/pluginos` and the same filter (assert on the fixture HTML's behavior as the existing test does).
  - `version-check.test.ts`: `isCompatibleProtocol(1) === true`, `isCompatibleProtocol(2) === false`.
  - `file-identity.test.ts`: `restampFileId` returns a new `syn_` id ≠ old and persists it so `resolveFileId` returns the new one.
  - `presence.test.ts` (happy-dom): toggling `document.visibilityState` to `hidden` posts a `visibility` message with `"hidden"`; a received `ping` frame is answered with `pong` carrying the same `t`.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin` → FAIL on the new tests.
- [ ] **Step 3:** Implement. Keep the never-give-up reconnect loop and sticky mismatch banner; the banner text must not mention killing processes.
- [ ] **Step 4:** Run `npm test -w packages/bridge-plugin` → PASS; `npm run build -w packages/bridge-plugin` succeeds. Show full output.
- [ ] **Step 5:** Commit (`feat(bridge-plugin): protocol-based discovery, stable ids, presence`).

---

### Task 8: Diagnosis in `get_status` and `wait_for_reconnect`

**Files:**
- Create: `packages/mcp-server/src/diagnose/scan.ts`, `packages/mcp-server/src/diagnose/processes.ts`
- Modify: `packages/mcp-server/src/server.ts` (`get_status`, `wait_for_reconnect`, first-result warning)
- Test: `packages/mcp-server/src/diagnose/__tests__/scan.test.ts`, `packages/mcp-server/src/__tests__/wait-for-reconnect.test.ts` (update)

**Interfaces:**
- Produces:
  - `processes.ts`: `interface PluginosProcess { pid: number; version: string | null; parentApp: string; command: string }`; `listPluginosProcesses(psOutput?: string): PluginosProcess[]` (parses `ps -axo pid,ppid,command`; `version` from `pluginos@x.y.z` in the command or the npx cache package.json path; `parentApp` via `detectHostApp`).
  - `scan.ts`: `interface Diagnosis { daemon: DiscoveryInfo | null; legacyServers: Array<{ port: number; serverVersion: string; pluginConnected: boolean | null }>; processes: PluginosProcess[]; advice: string[] }`; `diagnose(opts: { portRange: [number, number]; controlPort: number; psOutput?: string }): Promise<Diagnosis>`. Legacy detection: GET `/state.json` with `version === 1` and a `serverVersion`. `advice` lines name the app and the pin to change, e.g. `Steve runs PluginOS 0.5.0 from its installed extension. Update or remove that extension, then run: npx pluginos doctor`.
  - `get_status` when no file is connected adds `diagnosis: { legacyServers, advice }`. The first tool result of each session appends `_warning` (once) when `advice` is non-empty. `wait_for_reconnect` returns immediately with `{ connected: false, reason, advice }` when a legacy server reports the plugin on it, or when the session is blocked (Task 3).

- [ ] **Step 1: Write failing tests:**
  - `scan.test.ts`: a `ps -axo pid,ppid,command` fixture with: pid 10 `/Applications/Claude.app/Contents/MacOS/Claude`; pid 11 (ppid 10) `.../disclaimer --pgroup -- npx -y pluginos@0.8.0`; pid 20 `/Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/Users/x/Library/Application Support/Steve`; pid 21 (ppid 20) `.../disclaimer --pgroup -- npx -y pluginos@0.5.0` → two processes, versions `0.8.0` and `0.5.0`, parent apps `Claude` and `Steve`; fake HTTP servers on 9731 (`/state.json` 0.8.0) → `legacyServers[0].serverVersion === "0.8.0"`; every `advice` string contains `npx pluginos doctor` and none contains `kill`.
  - `wait-for-reconnect.test.ts`: with a legacy server fixture and no plugin → returns within 1 s with `reason` mentioning the legacy version.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- src/diagnose src/__tests__/wait-for-reconnect.test.ts` → FAIL.
- [ ] **Step 3:** Implement. `diagnose` runs at most once per 10 s per daemon (cache).
- [ ] **Step 4:** Run → PASS; full suite.
- [ ] **Step 5:** Commit (`feat(mcp-server): explain legacy servers and pins in get_status`).

---

### Task 9: `pluginos doctor`

**Files:**
- Create: `packages/mcp-server/src/cli/doctor/collect.ts`, `packages/mcp-server/src/cli/doctor/fix.ts`, `packages/mcp-server/src/cli/doctor/index.ts`
- Modify: `packages/mcp-server/src/cli/index.ts` (add `doctor` case and usage line)
- Test: `packages/mcp-server/src/cli/__tests__/doctor.test.ts`

**Interfaces:**
- Consumes: Task 8 `diagnose`, `listPluginosProcesses`; Task 3 `legacyStateDir`, `stateDirV1`.
- Produces:
  - `collect.ts`: `interface DoctorReport { diagnosis: Diagnosis; desktopProfiles: Array<{ dir: string; name: string; extensionVersion: string | null; configEntries: Array<{ key: string; spec: string }> }>; claudeCode: Array<{ file: string; spec: string }> /* from ~/.claude.json mcpServers (top level and per project), the cwd's .mcp.json, and ~/.claude/plugins/cache/*/pluginos/*/.mcp.json */; npxCopies: Array<{ dir: string; version: string }>; legacyFiles: string[]; findings: Finding[] }`; `interface Finding { id: string; severity: "error" | "warn" | "info"; message: string; fix?: FixAction }`; `type FixAction = { kind: "stop-process"; pid: number } | { kind: "remove-file"; path: string } | { kind: "rewrite-pin"; file: string; jsonPath: string[]; from: string; to: string } | { kind: "remove-dir"; path: string } | { kind: "manual"; steps: string[] }`; `collectReport(opts: { home: string; appSupportDir: string; psOutput?: string; currentVersion: string }): Promise<DoctorReport>`.
  - Desktop profiles: every directory under `appSupportDir` (macOS `~/Library/Application Support`, Windows `%APPDATA%`) containing `Claude Extensions` or `claude_desktop_config.json`; extension = any `Claude Extensions/*pluginos*/manifest.json`; config entries = `mcpServers.*` whose args contain `pluginos`. Findings: a profile with both an extension and a config entry → `warn` "two PluginOS entries"; any spec pinned below `currentVersion`'s major → `error` with `rewrite-pin` (config) or `manual` (extension).
  - `fix.ts`: `applyFixes(findings: Finding[], ask: (q: string) => Promise<boolean>): Promise<Array<{ id: string; applied: boolean; error?: string }>>` — asks once per finding with a `fix` (not for `manual`, which is printed); `rewrite-pin` writes `<file>.bak` first; `stop-process` sends SIGTERM only to processes whose version is < 1.0.
  - `index.ts`: `runDoctor(args: string[]): Promise<number>` — prints a grouped report; `--fix` uses readline y/n; `--json` prints the report as JSON; exit 0 when no `error` findings remain.

- [ ] **Step 1: Write failing tests** (temp HOME and appSupport fixtures mirroring Dimi's machine: `Claude/Claude Extensions/local.dxt.dimitrios-arapis.pluginos/manifest.json` 0.8.0 + `Claude/claude_desktop_config.json` with `pluginos@0.8.1`; `Steve/...` 0.5.0 + `pluginos@0.8.1`; `.npm/_npx/<hash>/node_modules/pluginos/package.json` 0.5.0; `.pluginos/server.pid.lock` 0 bytes):
  - report lists 2 profiles named `Claude` and `Steve` with their extension versions and config specs; 2 "two PluginOS entries" warnings; `legacyFiles` includes `server.pid.lock`; `npxCopies` includes 0.5.0.
  - `applyFixes` with `ask` always true on a `rewrite-pin` finding (`currentVersion: "1.0.0"`) → config now contains `pluginos@1.0.0`, `.bak` holds the old content; with `ask` false → file unchanged.
  - `stop-process` for a 1.x process is never offered.
  - `runDoctor(["--json"])` output parses as `DoctorReport`; no message in the report contains the word `kill`.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- src/cli/__tests__/doctor.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS; then run `cd /Users/dimi/Documents/Projects/PluginOS && npm run build -w packages/mcp-server && node packages/mcp-server/bin/pluginos.js doctor` on Dimi's real machine (report only, no `--fix`) and paste the output into the task report. Expected: both profiles, both stale extensions, the empty lock and the npx copies are listed.
- [ ] **Step 5:** Commit (`feat(cli): add pluginos doctor`).

---

### Task 10: Pins, docs, skill, beta

**Files:**
- Modify: `packages/claude-plugin/.mcp.json` (args `["-y", "pluginos@<version>"]`), `scripts/bump-lockstep.cjs`, `scripts/check-version-lockstep.cjs` (both cover `.mcp.json`), `INSTALL.md`, `README.md` (multi-session paragraph), `packages/claude-plugin/skills/pluginos-figma/SKILL.md` (file targeting by name, no URLs, `doctor` instead of any restart/kill advice), `CHANGELOG.md` (1.0.0-beta.1 entry with migration notes), `packages/mcp-server/package.json` (`@modelcontextprotocol/sdk` floor `^1.32.1`)
- Test: existing `scripts` checks + `packages/claude-plugin/__tests__/plugin-manifest.test.ts` (assert `.mcp.json` spec equals package version)

- [ ] **Step 1:** Add the failing assertion to `plugin-manifest.test.ts`: `.mcp.json` `mcpServers.pluginos.args[1] === "pluginos@" + pkg.version`. Run `npm test -w packages/claude-plugin` → FAIL.
- [ ] **Step 2:** Update both lockstep scripts and `.mcp.json`; update docs and skill. `grep -rn -i "kill" INSTALL.md README.md packages/claude-plugin packages/mcp-server/src --include=*.md --include=*.ts` returns no agent-facing advice to kill processes (test files and `doctor`'s SIGTERM code excepted).
- [ ] **Step 3:** Bump to `1.0.0-beta.1`: `cd /Users/dimi/Documents/Projects/PluginOS && npm version 1.0.0-beta.1 -w packages/mcp-server && node scripts/bump-lockstep.cjs`.
- [ ] **Step 4:** Run `npm run check` (lint → format → build:shared → typecheck → build → test). Show the full output; all must pass, including skill budget and lockstep checks.
- [ ] **Step 5:** Commit (`chore(release): 1.0.0-beta.1 with pinned plugin config`). Do not publish; publishing to npm `next` and pushing the branch need Dimi's go-ahead (npm OTP).

---

### Task 11: Acceptance on Dimi's machine (manual, beta gate for Plan 1)

**Files:**
- Create: `docs/superpowers/research/2026-12-xx-plan1-acceptance.md`

- [ ] **Step 1:** With Dimi's go-ahead: install the beta plugin build (`npx pluginos@1.0.0-beta.1 install`, then re-import the manifest in Figma) and point one Claude Code session at the local build. Nothing on the machine is cleaned up first.
- [ ] **Step 2:** Spec test 10, shortened to 20 minutes for this gate: Claude and Steve sessions (each with a 1.x entry added by Dimi) on two different files, toggling. Record: processes killed (must be 0), disconnect banners (0), plugin reopens (0), every write landed in its own file.
- [ ] **Step 3:** Spec test 13: close Claude, open Steve 5 min later; Steve's `get_status` shows the file without reopening the plugin.
- [ ] **Step 4:** Spec test 14: `npx pluginos@1.0.0-beta.1 doctor` lists every stale entry; run `--fix` only on items Dimi approves.
- [ ] **Step 5:** Record results; any failure becomes a bug task before Plan 2 starts. Commit the acceptance record.
