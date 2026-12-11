# PluginOS 1.0 Plan 3 — MCP surface and large files: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agents get typed, capped tool results; any long call reports progress and can be cancelled instead of failing at 30 s. Large pages are scanned in budgeted chunks they can resume. Two new orientation ops, `overview` and `screenshot`, tell an agent where it is.

**Architecture:**
- **Daemon tools** move to `registerTool`, with annotations, `outputSchema` and `structuredContent` (plus a compact text mirror) and a 48 KB cap. The shim adds server `instructions` and forwards progress and cancellation between agent and daemon.
- **Daemon and plugin protocol** gains `PROGRESS` and `CANCEL` messages. The daemon opts in per request, so older plugins and older daemons keep working.
- **Bridge request timeout** becomes an idle timeout of 60 s that resets on each progress message.
- **Scans:** the plugin runs page scans through one `budgetedScan` helper. It yields with a Figma API await, reports progress, honours cancel and returns `partial` results with `next_offset`.

**Tech Stack:** TypeScript, `@modelcontextprotocol/sdk` 1.32.1, zod, Vitest, the Figma Plugin API (`documentAccess: "dynamic-page"`).

**Spec:** `docs/superpowers/specs/2026-12-08-pluginos-v1-design.md` covers sections 6.7, 6.8, 6.9 (`overview` and `screenshot` only) and acceptance test 9. Section 6.8 adopts `docs/superpowers/specs/2026-06-20-large-file-robustness-design.md`, amended here as listed below. Read both specs first. Recon of the current code, with file:line references: `.superpowers/sdd/plan-3-recon.md`.

Roadmap:
- Plans 1, 6a and 2 shipped as `1.0.0-beta.3`, including Plan 2.1.
- Plan 4: new ops for Draw, Motion, shaders, layout, variables and docs, plus the typings bump.
- Plan 5: other editors and saved recipes, which includes `tools/list_changed` on recipe change.

**Amendments to the 2026-06-20 spec (controller calls, listed for Dimi):**
1. **Yielding:** scans yield with a Figma API await (`await figma.getNodeByIdAsync(figma.root.id)`), never `setTimeout` or microtasks. The background-tab research (`docs/superpowers/research/2026-12-09-background-tab-measurement.md`) found `setTimeout` clamped to about 1 s in hidden tabs.
2. **Page loading:** `allPages()` and `pageByName()` load pages one at a time with `page.loadAsync()`, never `figma.loadAllPagesAsync()`, which is a Plan 2 global constraint. The rewritten error text names those helpers.
3. **Progress is in scope.** The spec's "streaming progress out of scope" is overridden by v1 spec 6.7.
4. **`validate_ds_compliance`** joins the budgeted ops, since it is in `GUARDED_OPS`.

## Global Constraints

Spec values are copied verbatim.

- Tools stay six: `list_operations`, `run_operation`, `execute_figma`, `get_status`, `list_files`, `wait_for_reconnect`.
- Register with `registerTool`: `outputSchema` + `structuredContent`, with a compact text mirror in `content`. Annotations: `get_status`, `list_*` read-only; `run_operation` / `execute_figma` not read-only, destructive hint true. `wait_for_reconnect` is read-only too.
- Server `instructions` carry the scope / confirm / hint / file-targeting protocol, shrinking the skill.
- Server version reported from package.json, through `getPackageVersion()` in `packages/mcp-server/src/version.ts`.
- Progress: if the client sends a progress token, ops report per batch/page. Cancellation (`notifications/cancelled`) sends `cancel` to the plugin; ops check a cancel flag between batches. No fixed 30 s timeout: a call fails only after 60 s without progress, or the client's own limit.
- `list_operations` returns categories first unless a category is given.
- Hard output cap per result (48 KB) with a truncation `_hint`.
- Budgeted scans: `SCAN_BUDGET_MS = 22000`, `SCAN_CHECK_INTERVAL = 2000`, a `start` param, and a partial shape of `partial`, `scanned`, `total`, `next_offset` and `_hint`. `MAX_RESULTS` stays 200.
- Screenshots ≤ 800 px (long side) by default.
- Never call `figma.loadAllPagesAsync()`, and never move the user's page, selection or viewport. Error codes lead the error text. The 1150-token skill budget is CI-enforced and the skill currently sits at 1143.
- Compatibility:
  - A beta.3 plugin on this daemon must work unchanged: no progress, and cancel only before send.
  - This plugin on a beta.3 daemon must work unchanged: it sends no `PROGRESS` unless the request asks for it.
  - New protocol fields are optional.
- Test ports: use only 9880–9889 for new integration tests (free per recon). Never use 9499–9510.

## Review Focus

1. **A client that sends no progress token**, such as Claude Desktop today, must still get the whole result.
   - The bridge's 60 s idle timeout must not cut a scan that progresses.
   - Progress still flows plugin → daemon to reset the idle timer even when no token exists.
   - Test: Task 4, "progress resets idle timeout without a client token".
2. **Cancel after a request was sent but before the plugin starts the op** (it is still queued in the plugin's message loop).
   - The plugin must answer with `cancelled: true`, not run the op.
   - Test: Task 4, "cancel received before op start".
3. **A result over 48 KB whose bulk sits in a nested array**, e.g. `validate_ds_compliance` findings per category.
   - The cap must shrink the arrays and keep the JSON valid, not cut text mid-string.
   - Test: Task 2, "nested arrays shrink, output parses".
4. **`screenshot` on a node on a page that isn't loaded, or on a zero-size node.**
   - The first must load that page and export.
   - The second must return a coded error, not throw an opaque Figma error.
   - Tests: Task 8.
5. **`overview` on a file with many pages, run in a background tab.**
   - It must stay within budget and return `partial` with a page offset, not time out.
   - Test: Task 7, "overview pages budget".

---

### Task 1: Typed tool registration, annotations, version, compact text

**Files:**
- Modify: `packages/mcp-server/src/server.ts` (registrations at :356, :415, :611, :715, :759, :793; `ToolText`, `errorResult`, `withWarning` at :81–:110; the diagnose wrapper at :176–:190; `new McpServer` at :156)
- Modify: `packages/mcp-server/src/prelude/index.ts` (version source)
- Test: `packages/mcp-server/src/__tests__/tool-surface.test.ts` (new)

**Interfaces:**
- Produces:
  - `type ToolResult = { content: Array<{type:"text";text:string} | {type:"image";data:string;mimeType:string}>; structuredContent?: Record<string, unknown>; isError?: boolean }`
  - `function okResult(obj: Record<string, unknown>): ToolResult` sets `structuredContent = obj` and `content[0].text = JSON.stringify(obj)` (compact, no indent).
  - `errorResult(text)` keeps its shape and sets no `structuredContent`.
  - Tasks 2, 3 and 8 use these.

- [ ] **Step 1: Write the failing tests** with an in-memory MCP `Client` against `createServer(...)`, as existing server-tools tests do:
  - `tools/list` returns exactly the six names, each with `annotations`.
  - Read-only tools: `get_status`, `list_files`, `list_operations` and `wait_for_reconnect` have `readOnlyHint: true`.
  - `run_operation` and `execute_figma` have `readOnlyHint: false, destructiveHint: true, openWorldHint: false`.
  - Each tool has an `outputSchema` with `type: "object"`.
  - Calling `get_status` returns `structuredContent` equal to `JSON.parse(content[0].text)`, and the text has no `"\n  "` indentation.
  - The server's `serverVersion.version` equals the mcp-server `package.json` version.
  - `execute_figma` returns `preludeVersion` equal to that same version.
- [ ] **Step 2: Run and see them fail:** `npm test -w packages/mcp-server -- tool-surface`.
- [ ] **Step 3: Implement.**
  - `new McpServer({ name: "pluginos", version: getPackageVersion() })`.
  - The prelude's `PRELUDE_VERSION` comes from `getPackageVersion()`; delete `readPackageVersion()`.
  - Move each tool to `server.registerTool(name, { title, description, inputSchema, outputSchema, annotations }, handler)`.
  - `outputSchema`:
    - `get_status` and `list_files` get real zod objects of today's fields.
    - `run_operation`, `execute_figma`, `list_operations` and `wait_for_reconnect` get `z.object({}).passthrough()`.
  - Rewrite the diagnose wrapper and `withWarning` for `registerTool` and `ToolResult`. The warning goes into `structuredContent._warning` and the text mirror.
- [ ] **Step 4: Check.** Run `npm test -w packages/mcp-server`; the whole package must pass, because old tests parse `content[0].text`.
- [ ] **Step 5: Commit** `feat(server): register tools with schemas, annotations and real version`.

### Task 2: 48 KB result cap

**Files:**
- Create: `packages/mcp-server/src/result-cap.ts`
- Modify: `packages/mcp-server/src/server.ts` (`okResult` applies it to `run_operation` and `execute_figma` results)
- Test: `packages/mcp-server/src/__tests__/result-cap.test.ts`

**Interfaces:**
- Produces:
  - `export const RESULT_CAP_BYTES = 49152`
  - `export function capResult(obj: Record<string, unknown>, maxBytes = RESULT_CAP_BYTES): Record<string, unknown>`
  - It returns `obj` unchanged when `Buffer.byteLength(JSON.stringify(obj)) <= maxBytes`.

- [ ] **Step 1: Write the failing tests:**
  - "small result unchanged" returns the same object.
  - "top-level array shrinks":
    - Input: `{issues: <5000 items of ~40 bytes>}`.
    - Output is ≤ 49152 bytes and parses.
    - `truncated === true`.
    - `_hint` matches `/^Result cut to 48 KB: issues shows \d+ of 5000\. Narrow with scope, node_ids or page_name, or page with start\.$/`.
  - "nested arrays shrink, output parses": input `{findings: {color: [...3000], spacing: [...3000]}}`; both arrays shrink, the output is ≤ cap and valid JSON, and `_hint` names the largest array's path `findings.color`.
  - "no array to shrink":
    - Input: a single 100 KB string.
    - Output: `{truncated: true, bytes: <original>, preview: <first 2048 chars>, _hint: "Result over 48 KB and not reducible; narrow the request."}`.
  - An existing `_hint` is kept, and the cap hint is appended after `" "`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement `capResult`.** Repeatedly halve the largest array found within depth 3 until the result fits, recording `shown of original` for the hint's array, the largest one. Then wire it into `okResult` for the two tools.
- [ ] **Step 4: Run** `npm test -w packages/mcp-server`.
- [ ] **Step 5: Commit** `feat(server): cap tool results at 48 KB with a truncation hint`.

### Task 3: `list_operations` categories first; server instructions; slimmer skill

**Files:**
- Modify: `packages/bridge-plugin/src/operations/registry.ts:21-25` and the `__list_operations` branch in `packages/bridge-plugin/src/handle-execute.ts`
- Modify: `packages/mcp-server/src/server.ts` (`list_operations` handler and description)
- Create: `packages/mcp-server/src/instructions.ts`
- Modify: `packages/mcp-server/src/shim/passthrough-server.ts:57` (pass `instructions`)
- Modify: `packages/claude-plugin/skills/pluginos-figma/SKILL.md`
- Tests: `packages/bridge-plugin/src/operations/__tests__/list-operations.test.ts`, `packages/mcp-server/src/__tests__/instructions.test.ts`

**Interfaces:**
- Produces:
  - `listCategories(): Array<{ name: string; description: string; count: number }>`, with descriptions from `shared/src/categories.ts`.
  - `__list_operations` with params `{ category?: string }`:
    - no category: `{ categories, total }`;
    - `category: "all"`: every manifest, as today;
    - any other category: that category's manifests.
  - `export const SERVER_INSTRUCTIONS: string`.

- [ ] **Step 1: Write the failing tests:**
  - With no category, the result has `categories` with no `params` and no `description` per op, `total === 33` (or the current registry size), and `_hint === "Call list_operations({category}) for the operations in one category."`.
  - `category: "lint"` returns only lint ops with their params.
  - `category: "all"` returns everything.
  - An unknown category gives `{ error: "unknown_category", available: [...] }`.
  - `SERVER_INSTRUCTIONS` is ≤ 2500 characters and mentions `get_status` first, `list_files`, `scope`, `confirm: true`, `_hint`, `_next_hints`, `plan_id`, `readOnly` and `start`.
  - The shim's `initialize` result carries it in `instructions`, checked through `passthrough-server.test.ts`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
  - Instructions text: move the skill's "Tool routing", "Scope resolution", "Response handling", "Connection troubleshooting" and "Safe writes" rules into `SERVER_INSTRUCTIONS`, in the same imperative style. Add one line each:
    - "Large pages: a partial result has next_offset; re-run with start".
    - "Long calls report progress and can be cancelled".
  - SKILL.md: replace the moved sections with one line, "The server's instructions carry the targeting, scope, confirm, hint and safe-write rules; follow them." Keep "When this applies", "Don'ts" and the autogenerated recipes.
- [ ] **Step 4: Check.** Run `node scripts/check-skill-budget.cjs`; the target is ≤ 900 tokens. Then `npm run sync-ops -w packages/claude-plugin` and `npm test -w packages/claude-plugin -w packages/mcp-server -w packages/bridge-plugin`.
- [ ] **Step 5: Commit** `feat: categories-first list_operations and server instructions`.

### Task 4: Progress and cancel between plugin and daemon; idle timeout

**Files:**
- Modify: `packages/shared/src/protocol.ts`, adding the message types and factories:
  - `ProgressMessage { type:"PROGRESS"; id; done; total?; message? }`, plugin → server;
  - `CancelMessage { type:"CANCEL"; id }`, server → plugin;
  - optional `progress?: boolean` on `RunOperationMessage` and `ExecuteMessage`.
- Modify: `packages/mcp-server/src/WebSocketPluginBridge.ts` (`dispatch` ~:540–:626; `sendAndWait` :489)
- Modify: `packages/bridge-plugin/src/code.ts`, `dispatch.ts`, `handle-execute.ts` (cancel registry and progress sender)
- Modify: `packages/bridge-plugin/src/operations/context.ts` (add `ctx.progress`, `ctx.isCancelled`)
- Modify: `packages/bridge-plugin/src/status.ts` (features gain `"progress"`)
- Tests: `packages/mcp-server/src/__tests__/bridge-progress.test.ts` (port 9880), `packages/bridge-plugin/src/__tests__/progress-cancel.test.ts`

**Interfaces:**
- Produces:
  - Bridge: `sendAndWait(msg, timeoutMs, via?, kind?, signal?, onProgress?: (p: {done:number,total?:number,message?:string}) => void)`.
    - When `onProgress` is given, the bridge sets `msg.progress = true`.
    - `timeoutMs` is now the idle window. It resets on each `PROGRESS` for that id, whether or not `onProgress` is given.
    - An abort after send sends `CANCEL {id}` and keeps waiting up to 5 s for the plugin's reply. Without one, it rejects with `"Cancelled; the plugin did not confirm in 5 s, so the op may still finish."`.
  - Shared constant: `export const IDLE_TIMEOUT_MS = 60000`.
  - Plugin context:
    - `ctx.progress(done: number, total?: number, message?: string): void` throttles to at most 1 message per 500 ms and sends nothing unless the request had `progress: true`.
    - `ctx.isCancelled(): boolean`.
    - When an op returns after cancel, dispatch adds `cancelled: true` to its result.

- [ ] **Step 1: Write the failing tests.**
  - Bridge, with a scripted plugin socket:
    - "progress resets idle timeout without a client token": `timeout 300 ms`; the plugin sends `PROGRESS` every 200 ms for 1 s, then the result; the call resolves.
    - "idle timeout": no messages, so it rejects after about 300 ms with `"No response or progress for 300 ms"`.
    - "abort after send emits CANCEL": the plugin receives `{type:"CANCEL", id}`.
    - "cancel confirmed": the plugin replies with `cancelled: true`, and the result resolves with it.
    - "unconfirmed cancel": rejects with the text above after 5 s; use fake timers.
    - "no `progress: true` sent when `onProgress` absent".
  - Plugin:
    - "cancel received before op start": `CANCEL` arrives before dispatch begins, so the result is `{ cancelled: true }` and the op never ran.
    - "ctx.progress throttles".
    - "ctx.progress is silent without `progress: true`".
    - The status `features` includes `"progress"`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
  - The bridge keeps `pending.get(id)` with an idle timer that `PROGRESS` resets.
  - The plugin keeps `cancelled: Set<string>`, filled by `CANCEL`. The message loop handles `CANCEL` before queued work, because `code.ts` receives it through the same `onmessage`.
  - `run_operation` and `execute_figma` daemon budgets change from fixed totals to `IDLE_TIMEOUT_MS`. `execute_figma` keeps its own user `timeout`, enforced in the plugin.
- [ ] **Step 4: Run** `npm test -w packages/shared -w packages/mcp-server -w packages/bridge-plugin`.
- [ ] **Step 5: Commit** `feat: progress and cancel between daemon and plugin; 60 s idle timeout`.

### Task 5: Progress and cancel from the agent through the shim (acceptance test 9)

**Files:**
- Modify: `packages/mcp-server/src/server.ts`:
  - `run_operation` and `execute_figma` handlers read `extra._meta?.progressToken` and pass `onProgress` to the bridge.
  - Each progress is sent with `extra.sendNotification({ method: "notifications/progress", params: { progressToken, progress: done, total, message } })`.
  - `extra.signal` is already passed.
- Modify: `packages/mcp-server/src/shim/passthrough-server.ts:70`. `link.callTool(..., undefined, { timeout: FORWARD_TIMEOUT_MS, signal: extra.signal, resetTimeoutOnProgress: true, onprogress })`. `onprogress` re-sends each progress to the agent under the agent's own `progressToken`, and only when the agent sent one.
- Modify: `packages/mcp-server/src/server.ts` `execute_figma` input: `timeout` max becomes 120000. The description says long scripts should call `PluginOS.progress(done, total)`.
- Modify: `packages/mcp-server/src/prelude/source.ts`: add `P.progress = (done, total, message) => globalThis.__pluginosProgress?.(done, total, message)`. The plugin sandbox defines `__pluginosProgress` from `ctx.progress`.
- Test: `packages/mcp-server/src/__tests__/progress-cancel.integration.test.ts` (ports 9881–9882) and an extension of `shim/__tests__/passthrough-server.test.ts`.

- [ ] **Step 1: Write the failing tests** (acceptance test 9). They run a real daemon, a real shim and an MCP `Client` on the agent side, with a scripted plugin.
  - "progress reaches the agent":
    - The agent calls `run_operation` `lint_styles` with an `onprogress` callback.
    - The scripted plugin sends 3 `PROGRESS` messages, then the result.
    - The agent's callback fires 3 times with increasing `progress`, and the result arrives.
  - "cancel reaches the plugin":
    - The agent aborts its `AbortController` after the first progress.
    - The scripted plugin receives `CANCEL` with the request id, replies `{ partial: true, cancelled: true, scanned: 2000 }`, and the daemon logs no unhandled error.
  - "no token, no notifications": without `onprogress` the call still resolves, and the agent receives no `notifications/progress`.
  - `PluginOS.progress` in `execute_figma` reaches the agent; drive it with a scripted plugin that emits `PROGRESS`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement** as listed under Files.
- [ ] **Step 4: Run** `npm test -w packages/mcp-server`.
- [ ] **Step 5: Commit** `feat: forward progress and cancellation from agent to plugin`.

### Task 6: Budgeted, resumable scans

**Files:**
- Create: `packages/bridge-plugin/src/operations/budget.ts`
- Modify: `packages/bridge-plugin/src/operations/context.ts`, adding the constants beside `MAX_RESULTS`:
  - `SCAN_BUDGET_MS = 22000`
  - `SCAN_CHECK_INTERVAL = 2000`
  - `GUARDED_OPS` manifests get `start`
- Modify: the 10 `GUARDED_OPS` in `lint.ts`, `accessibility.ts`, `validate.ts` (+ `checks/*`), `components.ts` and the spacing and text audits: replace `for (const node of nodes)` with `budgetedScan`.
- Tests: `packages/bridge-plugin/src/operations/__tests__/budget.test.ts`, plus one partial-shape test per op file

**Interfaces:**
- Produces:
  - `export async function budgetedScan<T extends SceneNode>(nodes: readonly T[], perNode: (n: T, i: number) => void | Promise<void>, opts: { startIndex?: number; budgetMs?: number; ctx: Pick<OperationContext,"progress"|"isCancelled"|"figma">; now?: () => number }): Promise<{ scanned: number; total: number; partial: boolean; nextOffset: number | null; cancelled: boolean }>`
  - Every `SCAN_CHECK_INTERVAL` nodes it:
    - checks the budget and cancel;
    - calls `ctx.progress(i, total, "scanning")`;
    - yields with `await ctx.figma.getNodeByIdAsync(ctx.figma.root.id)`.
  - `export function partialFields(r): { partial:true; scanned; total; next_offset; _hint } | {}`. The `_hint` text is verbatim from the 2026-06-20 spec: `Scan stopped at ${scanned}/${total} nodes after ${secs}s. Re-run with start: ${next} to continue, or narrow with scope:'selection' or node_id.` When cancelled, the hint is `Cancelled at ${scanned}/${total} nodes. Re-run with start: ${next} to continue.`

- [ ] **Step 1: Write the failing tests** with a fake clock and mock-figma:
  - "stops at the budget": nextOffset is a multiple of 2000.
  - "resume scans the remaining nodes only": the perNode call counts sum to total.
  - "cancel stops at the next check".
  - "yields via getNodeByIdAsync, never setTimeout": spy on both.
  - "progress called per interval".
  - For `lint_styles`, a 6000-node page with a budget forced to 0 returns `{ partial: true, scanned: 2000, total: 6000, next_offset: 2000, _hint: <exact> }`.
  - With `start: 2000` it continues.
  - Existing tests still pass.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement** `budgetedScan` and adopt it in all 10 ops. Each op's manifest `returns` gains `partial?, scanned?, total?, next_offset?`, and its params gain `start: { type: "number", required: false, description: "Resume a partial scan at this node index (from next_offset)" }`.
- [ ] **Step 4: Run** `npm test -w packages/bridge-plugin` and `npm run sync-ops -w packages/claude-plugin`.
- [ ] **Step 5: Commit** `feat(ops): budgeted, resumable page scans with progress and cancel`.

### Task 7: `overview` op, page helpers and the page-load error rewrite

**Files:**
- Create: `packages/bridge-plugin/src/operations/overview.ts` (register in `operations/index.ts`; add to `READ_ONLY_OPS`; `nodeScope: false`)
- Modify: `packages/mcp-server/src/prelude/source.ts`, adding `PluginOS.allPages()` and `PluginOS.pageByName(name)`
- Modify: `packages/bridge-plugin/src/handle-execute.ts:46` (error rewrite) and `packages/mcp-server/src/server.ts:50` (`LEADING_CODE` gains `PLUGINOS_PAGE_NOT_LOADED`)
- Tests: `operations/__tests__/overview.test.ts`, `prelude/__tests__/pages.test.ts`, `__tests__/execute-page-error.test.ts`

**Interfaces:**
- Produces:
  - `overview` params: `{ start?: number }`, a page index.
  - `overview` returns:
    `{ editor_type, file_name, current_page, pages: Array<{ id, name, top_level: number, frames: number, components: number, component_sets: number }>, variables: { collections: Array<{ name, modes: string[], count: number }> }, styles: { paint, text, effect, grid, effect_blur: number }, partial?, scanned?, total?, next_offset?, _hint?, _next_hints }`
  - Per page, it does `await page.loadAsync()`, counts `page.children` by type and uses `page.findAllWithCriteria({ types: ["COMPONENT", "COMPONENT_SET"] })`.
  - It goes through `budgetedScan` over pages, with `SCAN_CHECK_INTERVAL` 1 for pages.
  - `_next_hints: ["validate_ds_compliance", "list_variables"]`.
  - Per-node heavy-effect counts are left to Plan 4's `audit_effects`; `effect_blur` counts effect styles that contain a blur. *(Controller call, listed for Dimi.)*
  - `PluginOS.allPages(): Promise<PageNode[]>` loads each page in order with `loadAsync` and returns `figma.root.children`.
  - `PluginOS.pageByName(name: string): Promise<PageNode | null>` loads only the match, comparing case-insensitively.
  - Error rewrite: a plugin error matching `/has not been explicitly loaded|loadAsync\(\)/` becomes `PLUGINOS_PAGE_NOT_LOADED: that page isn't loaded yet. Call 'await page.loadAsync()' first, or use 'await PluginOS.pageByName(name)' / 'await PluginOS.allPages()'.`

- [ ] **Step 1: Write the failing tests:**
  - "overview counts" on a 3-page mock.
  - "overview pages budget": a budget forced to 0 returns `partial` with `next_offset: 1` over pages.
  - `overview` never calls `loadAllPagesAsync` (spy).
  - `allPages` calls `loadAsync` once per page and never `loadAllPagesAsync`.
  - `pageByName` loads one page.
  - "page error rewritten": the plugin throws the raw Figma message, and the tool text starts with `PLUGINOS_PAGE_NOT_LOADED`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the three package tests and `npm run sync-ops -w packages/claude-plugin`.
- [ ] **Step 5: Commit** `feat: overview op, page helpers and page-load error`.

### Task 8: `screenshot` op returning MCP image content

**Files:**
- Create: `packages/bridge-plugin/src/operations/screenshot.ts` (read op, `nodeScope: false`)
- Modify: `packages/mcp-server/src/server.ts` (`run_operation` turns a result `_image` into an image content item)
- Modify: `packages/shared/src/operation-kinds.ts`
- Tests: `operations/__tests__/screenshot.test.ts`, `mcp-server/src/__tests__/screenshot-content.test.ts`

**Interfaces:**
- Produces:
  - `screenshot` params: `{ node_id?: string; max_size?: number }`.
    - `max_size` defaults to 800, with a range of 100–1600.
    - Without `node_id`, it uses the first selected node.
  - Plugin result: `{ node_id, name, width, height, bytes, _image: { data: <base64>, mimeType: "image/png" } }`.
  - The server returns:
    - `content: [{ type: "image", data, mimeType }, { type: "text", text: <compact JSON without _image> }]`;
    - `structuredContent` without `_image`.
  - The 48 KB cap is not applied to the image item.

- [ ] **Step 1: Write the failing tests:**
  - "exports at long side ≤ max_size": the mock `exportAsync` receives `{ format: "PNG", constraint: { type: "WIDTH" | "HEIGHT", value: 800 } }`, using the long side of 1600×400 → WIDTH 800.
  - "loads the node's page first": a node on an unloaded page gets its `loadAsync` called.
  - No `node_id` and no selection → `{ error: "no_target", _hint: "Pass node_id, or ask the user to select a layer." }`.
  - A zero-size node → `{ error: "empty_node" }`.
  - On the server, the result content has an image item first, and `structuredContent` has no `_image`.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.** Use `figma.getNodeByIdAsync`, then the node's page `loadAsync`, then `exportAsync`. Base64-encode in chunks of 0x8000 bytes using `figma.base64Encode`.
- [ ] **Step 4: Run** the tests and `npm run sync-ops -w packages/claude-plugin`.
- [ ] **Step 5: Commit** `feat(ops): screenshot returns a PNG as MCP image content`.

### Task 9: Panel dark mode and doctor channel pins

**Files:**
- Modify: `packages/bridge-plugin/src/bootloader.html` (before `document.open()`)
- Modify: `packages/bridge-plugin/src/ui/theme.ts`
- Modify: `packages/mcp-server/src/cli/doctor/collect.ts` (:134 `isUnpinnedNpmSpec`, :139 `pinnedVersion`, :146–:171)
- Tests: `bridge-plugin/src/__tests__/theme.test.ts`, `__tests__/bootloader-theme.test.ts`, `mcp-server/src/cli/__tests__/doctor.test.ts`

**Interfaces:**
- Produces:
  - The bootloader sets `window.__POS_FIGMA_THEME__ = "dark" | "light"` before `document.open()`. The value comes from `document.documentElement.classList.contains("figma-dark")`, which Figma adds because `showUI` uses `themeColors: true`.
  - `detectInitialTheme()` checks, in order:
    1. `window.__POS_FIGMA_THEME__`;
    2. a `figma-dark` / `figma-light` class on `<html>`;
    3. `matchMedia`.
  - `pinnedVersion(spec)` keeps prerelease tags: `pluginos@1.0.0-beta.1` → `"1.0.0-beta.1"`.
  - Comparison is semver, with a prerelease below its release and `beta.1 < beta.3`.
  - `pluginos@next` is classified as the channel `next`. Its finding has severity `info`: `<file> runs "<key>" as pluginos@next, the beta channel; it starts the newest beta each time.` It has no fix.

- [ ] **Step 1: Write the failing tests:**
  - Theme:
    - The global wins over `matchMedia`.
    - The class is the fallback.
    - The bootloader test asserts the global is set from a `figma-dark` html class before the write.
  - Doctor:
    - `@next` gives an info finding with the exact text.
    - `pluginos` and `@latest` keep today's warning.
    - `@1.0.0-beta.1` against `1.0.0-beta.3` is stale.
    - `@1.0.0-beta.3` against `1.0.0-beta.3` is not stale.
- [ ] **Step 2: Run them and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -w packages/bridge-plugin -w packages/mcp-server`.
- [ ] **Step 5: Commit** `fix: panel follows Figma's theme; doctor understands channel and beta pins`.

### Task 10: Docs, rules and the whole-repo check

**Files:** `README.md` (ops count, overview/screenshot, progress and cancel, partial scans), `INSTALL.md`, `CHANGELOG.md` (new `## Unreleased` above beta.3), `.claude/rules/adding-operations.md` (`budgetedScan`, `start`, `ctx.progress`/`isCancelled`, image results), `.claude/rules/architecture.md` (tool registration, instructions in the shim, PROGRESS/CANCEL, idle timeout, result cap), `packages/claude-plugin` ops reference (sync-ops).

- [ ] **Step 1:** Update the docs. Every number must match the code: op count, 48 KB, 60 s, 22 s, 2000, 800 px.
- [ ] **Step 2: Run** `npm run check` and keep the full output for the report.
- [ ] **Step 3: Commit** `docs: Plan 3 surface, progress, partial scans, overview and screenshot`.

### Task 11 (controller with Dimi, after merge): beta.4 and on-device checks

- [ ] **Step 1:**
  - Bump with `npm run release:prerelease -w packages/mcp-server` on a branch, then open a PR.
  - After merge, tag `v1.0.0-beta.4` and fast-forward `release`. Dimi has approved this sequence for each beta (2026-12-11).
- [ ] **Step 2: On device**, in the `PluginOS smoke` file plus one large file of Dimi's choosing:
  - `overview` on the large file.
  - `lint_styles` with `scope: "page"`, `confirm: true` on the largest page:
    - progress shows in Claude Code;
    - a partial result resumes with `start`;
    - Esc cancels it and the panel's running card clears.
  - `screenshot` of a frame on another page; Dimi's view does not move.
  - The panel follows Figma's dark theme on open.
  - `doctor` shows `@next` as info.
- [ ] **Step 3:** Record the results in `docs/superpowers/research/2026-12-xx-plan3-acceptance.md` (`git add -f`). Any failure becomes a bug task before Plan 4.
