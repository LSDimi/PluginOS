# PluginOS 1.0 — Plan 2: Safe writes

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Agent writes never move the designer's view, never collide in one file, never apply a bulk change unasked, and can be reverted without clobbering human edits.

**Architecture:** Every op declares `read | write`; the daemon serialises writes per file. Bulk writes come back as a plan the agent applies by `plan_id`, which the daemon stores and hands over. The plugin wraps every write in a journal entry: before/after values per node, stored in the file's root plugin data, preceded by a sparse version-history checkpoint. `execute_figma` code runs against a sandboxed `figma` proxy that enforces the focus guard and read-only mode and records before-values. `revert` restores only values nobody has changed since. The plugin panel lists sessions per file.

**Tech Stack:** TypeScript strict, `@figma/plugin-typings` 1.125.0 (has `saveVersionHistoryAsync`, `PageNode.on("nodechange")`), `ws`, `@modelcontextprotocol/sdk` ^1.32.1, Vitest (+ happy-dom for UI), webpack, tsup.

**Spec:** `docs/superpowers/specs/2026-12-08-pluginos-v1-design.md` — sections 6.4, 6.5, 6.12, R3–R5, R14, R15, acceptance tests 7, 8, 11, 12. Read it first. Roadmap: Plan 1 (shared server) and Plan 6a (release pipeline) are shipped in `1.0.0-beta.2`. Plan 3 owns the 30 s timeout, progress and cancel, so leave them alone here.

## Global Constraints

- **Error codes** (exact strings, at the start of the error message):
  - `PLUGINOS_FOCUS_GUARD`
  - `PLUGINOS_READ_ONLY`
  - `PLAN_STALE`
  - `PLAN_EXPIRED`
  - `PLAN_NOT_FOUND`
  - `REVEAL_NOT_ACTIVE_FILE`
- **Focus guard.** These calls throw `PLUGINOS_FOCUS_GUARD` unless they run inside `reveal`:
  - `figma.setCurrentPageAsync`
  - assigning `figma.currentPage`
  - `figma.viewport.center =`, `figma.viewport.zoom =`, `figma.viewport.scrollAndZoomIntoView`
  - assigning `PageNode.selection`

  Built-in ops never call any of them.
- **Bulk threshold:** more than 25 nodes, or more than 1 page.
- **Plans** expire after 10 min (600 000 ms), or when any affected node's recorded values change.
- **Same-file note:** a write result carries `_note` when another session wrote to the same file in the last 5 min (300 000 ms).
- **Checkpoint title:** `PluginOS · <session label> · <op>` (middle dots, U+00B7).
  - Taken once per session per file, before that session's first write.
  - Also taken before every bulk apply.
  - `PLUGINOS_CHECKPOINTS=off` disables checkpoints.
  - A null or failed checkpoint never blocks the write. The journal entry then records `checkpoint: null`, and the result says "no checkpoint".
- **Journal storage:**
  - Lives in `figma.root` plugin data, one key per entry: `pluginos/journal/<sessionId>/<n>`.
  - The index key is `pluginos/journal/<sessionId>/index`.
  - Keeps the last 20 entries per session.
  - Entries are capped at 65 536 bytes of JSON. Larger entries keep only node ids and the checkpoint reference (`truncated: true`).
- **Journaled properties.** The fixed list for `execute_figma` (and the maximum for built-ins): `name`, `visible`, `opacity`, `x`, `y`, `width`, `height`, `rotation`, `fills`, `strokes`, `effects`, `characters`, `layoutMode`, `primaryAxisSizingMode`, `counterAxisSizingMode`, `itemSpacing`, `paddingLeft`, `paddingRight`, `paddingTop`, `paddingBottom`, `layoutAlign`, `layoutGrow`, `boundVariables`, `componentProperties`.
- **`lastEditedBy` stamp:** node plugin data `pluginos/lastEditedBy` = JSON `{"label": string, "at": ISO-8601}`. Every journaled write stamps every node it touched.
- **Revert rule:**
  - A value is restored only if the current value deep-equals the recorded after-value. Otherwise the node is reported as `"changed by someone since"`.
  - A created node is removed only if all its journaled values still equal the after-values.
  - Removed nodes are never recreated; the result names the checkpoint instead.
- **Never use `figma.triggerUndo`.**
- **Never call `figma.loadAllPagesAsync`.** The manifest is `documentAccess: "dynamic-page"`. Use `PageNode.on("nodechange")` and `page.loadAsync()`.
- **Plugin data id:** stays `1626608701431483287`. No new manifest network access.
- **Skill budget:** `packages/claude-plugin/skills/pluginos-figma/SKILL.md` stays under 1150 tokens. After changing ops, run `npm run sync-ops -w packages/claude-plugin`.
- **No tool result, hint or doc may tell an agent to kill a process.**

## Review Focus

1. **A human edits a node between plan and apply.** The apply returns `PLAN_STALE`, applies nothing, and names the changed node. (Task 8)
2. **A human deletes a node that a journal entry touched.** `revert` skips it and reports "no longer exists"; the other nodes are restored, and nothing throws. (Task 9)
3. **`execute_figma` throws halfway through.** The changes made before the throw are still committed as a journal entry (`partial: true`) and can be reverted. (Task 5)
4. **One session runs a long write while another reads the same file.** The read is not blocked. Two writes to one file run strictly in order, and the second result carries `_note`. (Task 7)
5. **A view-only file.** `saveVersionHistoryAsync` rejects and `setPluginData` throws. Writes fail with Figma's own error. A read-only `execute_figma` still runs, and nothing crashes on the missing journal. (Tasks 5, 6)

---

### Task 1: Op kinds, session context in messages, `node_ids`

**Files:**
- Modify: `packages/shared/src/types.ts`
- Modify: `packages/shared/src/protocol.ts`
- Modify: `packages/shared/src/operation-kinds.ts`
- Modify: `packages/bridge-plugin/src/operations/*.ts` (every manifest)
- Modify: `packages/bridge-plugin/src/operations/context.ts`
- Modify: `packages/bridge-plugin/src/code.ts`
- Modify: `packages/mcp-server/src/server.ts`
- Test: `packages/bridge-plugin/src/operations/__tests__/operation-kinds.test.ts`
- Test: `packages/bridge-plugin/src/operations/__tests__/node-ids.test.ts`
- Test: `packages/mcp-server/src/__tests__/server-tools.test.ts`

**Interfaces:**
- **Produces, in `OperationManifest`:**
  - `kind: "read" | "write"` (required);
  - `touches?: readonly JournaledProp[]`, required when `kind` is `"write"`. Use `"create"` / `"remove"` for structural changes.
- **Produces, in shared:**
  - `type JournaledProp`, the union of the Global Constraints list plus `"create" | "remove"`;
  - `JOURNALED_PROPS: readonly JournaledProp[]`.
- **Produces, in `RunOperationMessage` and `ExecuteMessage`:**
  - `session: { id: string; label: string }`;
  - `checkpoints: boolean`;
  - `ExecuteMessage` also gets `readOnly: boolean`.
- **Produces:** `OperationContext.session: { id: string; label: string }` and `OperationContext.missing: string[]`, the `node_ids` that could not be found.
- **Background files:** when the file reports `visibility: "hidden"` and `scope: "selection"`, the result carries `_note: "This file is in a background tab; the selection may be stale. Prefer node_ids or scope: \"page\"."`.

- [ ] **Step 1: Write the failing tests.**
  - `operation-kinds.test.ts`:
    - Every registered op's `manifest.kind` equals `isReadOnlyOperation(name, {dry_run: false}) ? "read" : "write"`.
    - Every `write` op has a non-empty `touches` drawn from `JOURNALED_PROPS ∪ {"create","remove"}`.
  - `node-ids.test.ts`, with an inline figma mock providing `getNodeByIdAsync`:
    - `createOperationContext({node_ids: ["1:2","1:3"]})` resolves exactly those nodes, even when `scope` is given.
    - Unknown ids are listed in `ctx.missing`.
    - Every manifest that has a `scope` param also declares `node_ids`.
  - `server-tools.test.ts`:
    - The message sent by `run_operation` carries `session.id`, `session.label`, and `checkpoints: true`.
    - With `PLUGINOS_CHECKPOINTS=off` in the env, it carries `checkpoints: false`.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- operation-kinds node-ids && npm test -w packages/mcp-server -- server-tools`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Add `kind`/`touches` to all 29 manifests. Keep `operation-kinds.ts` as the server's source of truth; the test above keeps the two in agreement.
  - Resolve `node_ids` in `createOperationContext` through `figma.getNodeByIdAsync`. This takes precedence over `scope`.
  - When `scope: "selection"` resolves empty, `ctx.guard` returns `{ error: "Nothing selected in <file>", _hint: "pass scope: \"page\" or node_ids" }`.
  - Thread `session` through to `OperationContext`.
- [ ] **Step 4:** Run the same command. Expected: PASS. Then run `npm run typecheck`. Expected: exit 0.
- [ ] **Step 5:** Commit: `feat(ops): declare read/write kind and touched props; node_ids on scoped ops`.

### Task 2: Focus guard and read-only sandbox for `execute_figma`

**Files:**
- Create: `packages/bridge-plugin/src/sandbox/figma-proxy.ts`
- Modify: `packages/bridge-plugin/src/code.ts` (the `execute` branch)
- Create: `packages/mcp-server/src/lint/rules/no-focus-change.ts` (registered wherever the sibling rules are)
- Modify: `packages/mcp-server/src/server.ts`: add a `readOnly` input on `execute_figma`; a read-only call targets with kind `"read"`.
- Test: `packages/bridge-plugin/src/sandbox/__tests__/figma-proxy.test.ts`
- Test: `packages/bridge-plugin/src/operations/__tests__/no-focus-calls.test.ts`
- Test: `packages/mcp-server/src/lint/__tests__/no-focus-change.test.ts`

**Interfaces:**
- **Produces:**
  ```ts
  createSandbox(real: PluginAPI, opts: { readOnly: boolean; allowFocus: boolean; recorder?: Recorder }): { figma: PluginAPI; unwrap<T>(v: T): T }
  ```
  - Node objects reached through the proxy come back wrapped.
  - Method calls get their arguments unwrapped before reaching the real API.
- **Produces:**
  ```ts
  interface Recorder {
    before(node: BaseNode, prop: JournaledProp): void;
    created(id: string): void;
    removed(node: BaseNode): void;
  }
  ```
  The recorder's implementation comes in Task 5; this task only calls it.
- **Evaluation:** `code.ts` evaluates `(async function(figma){ <code> })(sandbox.figma)`, so user code sees the proxy under the name `figma`.

- [ ] **Step 1: Write the failing tests.**
  - `figma-proxy.test.ts`:
    - Each of the four focus calls throws an error starting with `PLUGINOS_FOCUS_GUARD` when `allowFocus` is false, and passes through when it is true.
    - With `readOnly: true`, all of these throw `PLUGINOS_READ_ONLY`:
      - setting any property on a node;
      - calling any method named `create*`, `remove`, `appendChild`, `insertChild`, `set*` (incl. `setPluginData`), or `*Async` setters such as `setFillStyleIdAsync`;
      - while `findAll`, `getNodeByIdAsync`, `loadAsync` and `exportAsync` still work.
    - `parent.appendChild(proxiedChild)` passes the real child to the real API.
    - `recorder.before(node,"x")` is called once per node per prop, before the first `node.x =`.
  - `no-focus-calls.test.ts`: read every non-test `.ts` file under `src/operations/` and assert none of them contains `setCurrentPageAsync`, `currentPage =`, `viewport.` or `.selection =`. Allow-list only `reveal.ts` (Task 3).
  - `no-focus-change.test.ts`: the lint rule warns on each of the four patterns, and is silent on `page.loadAsync()` and on reading `figma.currentPage.selection`.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- figma-proxy no-focus-calls && npm test -w packages/mcp-server -- no-focus-change`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The proxy uses `Proxy` with `get`/`set` traps and a `WeakMap` cache of wrapped nodes.
  - Arrays returned from the API (`children`, `findAll`, `selection`) are mapped to wrapped nodes.
  - Every result that has an `id` and a `type` is treated as a node.
  - The lint rule's message: `"Moves the user's view: use page.loadAsync() to reach other pages; only the reveal op may change page, selection or viewport."`
  - Bump the prelude version comment if the wrapping changes the evaluation shape.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(sandbox): focus guard and read-only mode for execute_figma`.

### Task 3: `reveal` op

**Files:**
- Create: `packages/bridge-plugin/src/operations/reveal.ts`
- Modify: `packages/bridge-plugin/src/operations/index.ts`
- Modify: `packages/shared/src/operation-kinds.ts`, adding `reveal` to `READ_ONLY_OPS`. It changes the view, not the document.
- Modify: `packages/mcp-server/src/server.ts`
- Test: `packages/bridge-plugin/src/operations/__tests__/reveal.test.ts`
- Test: `packages/mcp-server/src/__tests__/reveal-gate.test.ts`

**Interfaces:**
- **Params:** `reveal({ node_ids: string[] })`.
- **Returns:** `{ revealed: number, page: string }`.
- **Behaviour:**
  - The op switches to the nodes' page with `setCurrentPageAsync`.
  - It sets `page.selection` and calls `viewport.scrollAndZoomIntoView`.
- **Server gate:** `run_operation("reveal")` is refused with `REVEAL_NOT_ACTIVE_FILE: the user is in "<name>"` unless all of these hold:
  - the target file has the greatest `lastUserActivityAt` among connected files;
  - the file is not `background`.

- [ ] **Step 1: Write the failing tests.**
  - `reveal.test.ts`:
    - Nodes on page B while the current page is A → `setCurrentPageAsync(B)` is called once, the selection equals the nodes, and `scrollAndZoomIntoView` is called with them.
    - All ids unknown → `{ error }`, with no page change.
  - `reveal-gate.test.ts`, using the `bridgeWith()` helper from `session-target-safety.test.ts`:
    - Two files, with the target older in `lastUserActivityAt` → refused, `sendAndWait` never called.
    - Target newest and visible → sent.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- reveal && npm test -w packages/mcp-server -- reveal-gate`. Expected: FAIL.
- [ ] **Step 3:** Implement. The op description says: `"Show nodes to the user. Only when the user asked to see something."`
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(ops): reveal op, gated to the user's active file`.

### Task 4: Journal core and built-in write ops

**Files:**
- Create: `packages/bridge-plugin/src/journal/journal.ts`
- Create: `packages/bridge-plugin/src/journal/store.ts`
- Create: `packages/bridge-plugin/src/__tests__/helpers/mock-figma.ts`: a shared mock for this plan's tests, providing root plugin data, nodes with plugin data, `getNodeByIdAsync`, `createFrame`, and a `saveVersionHistoryAsync` stub.
- Modify: `packages/bridge-plugin/src/code.ts`: the `run_operation` branch wraps `write` ops.
- Modify: the 12 mutating op files, so they record through `ctx.journal`.
- Test: `packages/bridge-plugin/src/journal/__tests__/journal.test.ts`
- Test: `packages/bridge-plugin/src/journal/__tests__/store.test.ts`

**Interfaces:**
- **Produces:**
  ```ts
  interface JournalEntry {
    id: string;              // "<sessionId>/<n>"
    sessionId: string;
    sessionLabel: string;
    op: string;
    at: string;
    checkpoint: string | null;
    nodes: Array<{
      id: string;
      before: Partial<Record<JournaledProp, unknown>>;
      after: Partial<Record<JournaledProp, unknown>>;
    }>;
    created: string[];
    removed: Array<{ id: string; name: string; type: string }>;
    notJournaled: string[];
    partial: boolean;
    truncated: boolean;
  }
  ```
- **Produces:**
  - `beginEntry(session, op, checkpoint): JournalWriter`, where `JournalWriter` extends `Recorder` (Task 2) and adds `commit(opts?: {partial?: boolean}): JournalEntry`.
  - `commit` reads the after-values and stamps `pluginos/lastEditedBy` on every touched node that still exists.
- **Produces:**
  - `store.save(entry)`;
  - `store.list(sessionId?): JournalEntry[]`, newest first;
  - `store.get(id)`.
  - The store keeps the last 20 entries per session and applies the 65 536-byte cap.
- **Produces:** `OperationContext.journal: Recorder | undefined`, defined for write ops.
- **Write op results** gain `journal_entry: string`.

- [ ] **Step 1: Write the failing tests.**
  - `journal.test.ts`:
    - `set_fills` on 2 nodes produces an entry whose `before.fills`/`after.fills` match the mock values.
    - Both nodes' `pluginos/lastEditedBy` equals `{label, at}`.
    - `create_frame` lists the new id in `created`.
    - `delete_node` lists `{id,name,type}` in `removed`.
  - `store.test.ts`:
    - Saving 21 entries keeps 20, with the oldest key deleted.
    - A 70 000-byte entry is saved with `truncated: true`, no `before`/`after` values, and its node ids kept.
    - `list()` with no session returns every session's entries.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- journal store`. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - Values are stored as JSON clones.
  - `fills`/`strokes`/`effects` are stored as the plain arrays Figma returns.
  - `figma.mixed` is stored as the string `"__mixed__"` and is never restored.
- [ ] **Step 4:** Run `npm test -w packages/bridge-plugin`. Expected: PASS, with the existing op tests still green.
- [ ] **Step 5:** Commit: `feat(journal): per-session journal with lastEditedBy for built-in writes`.

### Task 5: Journal for `execute_figma`

**Files:**
- Modify: `packages/bridge-plugin/src/code.ts`: the `execute` branch creates a `JournalWriter`, passes it to `createSandbox` as `recorder`, and registers `nodechange` on `figma.currentPage` and on every page the code loads (by wrapping `loadAsync` in the proxy).
- Test: `packages/bridge-plugin/src/__tests__/execute-journal.test.ts`

**Interfaces:**
- Consumes: `createSandbox` (Task 2) and `beginEntry` (Task 4).
- **Behaviour:**
  - Created and removed ids come from `NodeChangeEvent` `CREATE`/`DELETE` changes.
  - A property set outside `JOURNALED_PROPS` adds `"<prop> on <nodeId>"` to `notJournaled`, at most 20 items, then `"… and N more"`.
  - The result gains `journal_entry` and, when `notJournaled` is non-empty, `_hint: "Some changes are not journaled — restore checkpoint <name> to undo them."`.
  - With `readOnly: true`, no entry is created.
  - Listeners are removed after `commit`.

- [ ] **Step 1: Write the failing tests.**
  - Code that sets `x` and `fills` on a node → an entry with both props.
  - Code that sets `cornerRadius` → `notJournaled` contains `"cornerRadius on <id>"`.
  - Code that sets `x`, then throws → an entry with `partial: true`, and the call still returns the error.
  - Code calling `figma.createFrame()` → its id is in `created`. Emit the mock `nodechange` `CREATE` event.
  - A read-only call → `store.list()` is unchanged.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- execute-journal`. Expected: FAIL.
- [ ] **Step 3:** Implement. `nodechange` is batched, so await one microtask flush (`await Promise.resolve()` twice) before `commit`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(journal): best-effort journal for execute_figma`.

### Task 6: Checkpoints

**Files:**
- Create: `packages/bridge-plugin/src/journal/checkpoint.ts`
- Create: `packages/bridge-plugin/src/operations/checkpoint.ts`: the manual `checkpoint` op, kind `write`, `touches: []`. Allow an empty `touches` for this op only, and add it to the Task 1 test's exceptions.
- Modify: `packages/bridge-plugin/src/code.ts`
- Test: `packages/bridge-plugin/src/journal/__tests__/checkpoint.test.ts`

**Interfaces:**
- **Produces:**
  ```ts
  ensureCheckpoint(session: {id,label}, op: string, opts: { enabled: boolean; force: boolean }): Promise<string | null>
  ```
  - It returns the title of the version it saved, or the title already recorded for the session, or null.
  - It records once per session per file under root plugin data `pluginos/checkpointed/<sessionId>`.
  - `force` is used for bulk applies.
- **Calls:** `code.ts` calls `ensureCheckpoint` before every write op and before every non-read-only `execute_figma`, and passes the result to `beginEntry`.

- [ ] **Step 1: Write the failing tests.**
  - First write → `saveVersionHistoryAsync("PluginOS · Claude (Steve) · set_fills")` is called once.
  - Second write, same session → not called again.
  - Different session → called.
  - `force: true` → called again.
  - `enabled: false` → never called, returns null.
  - Rejecting mock → returns null, and the write still runs. The op result includes `"no checkpoint"` in `_note`.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- checkpoint`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(journal): sparse version-history checkpoints`.

### Task 7: Per-file write queue and same-file note

**Files:**
- Create: `packages/mcp-server/src/write-queue.ts`
- Modify: `packages/mcp-server/src/WebSocketPluginBridge.ts` (`sendAndWait` gains `kind`)
- Modify: `packages/mcp-server/src/server.ts`
- Modify: the daemon's handover idle check (find it through `HandoverOffer` in `packages/mcp-server/src/agent/`), so in-flight queued writes count as busy.
- Test: `packages/mcp-server/src/__tests__/write-queue.test.ts`

**Interfaces:**
- **Produces:**
  ```ts
  class WriteQueue {
    run<T>(fileId: string, sessionLabel: string, fn: () => Promise<T>): Promise<{ value: T; note?: string }>;
    busy(): boolean;
    recentWriters(fileId: string, exceptLabel: string, now?: number): string[];
  }
  ```
  - Writes to one file run one at a time, in arrival order.
  - A failed write does not block the next one.
  - `note` is `"Also edited by <labels> in the last 5 min."`.
- **Reads:** `sendAndWait` with kind `"read"` bypasses the queue.

- [ ] **Step 1: Write the failing tests.**
  - Two writes to file A, the first resolving after 50 ms → the second starts only after the first settles.
  - A read to A during the first write completes before it.
  - Writes to A and B run concurrently.
  - The first write rejects → the second still runs.
  - Session "S1" writes, then "S2" writes within 5 min → S2 gets `note` naming S1. After 5 min + 1 ms (injected `now`) → no note.
  - `busy()` is true while a write is queued or running.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- write-queue`. Expected: FAIL.
- [ ] **Step 3:** Implement, and surface `note` as `_note` in the `run_operation`/`execute_figma` result.
- [ ] **Step 4:** Run `npm test -w packages/mcp-server`. Expected: PASS, including the existing handover tests.
- [ ] **Step 5:** Commit: `feat(daemon): per-file write queue with same-file edit note`.

### Task 8: Plan-then-apply for bulk writes

**Files:**
- Modify: every mutating op file: add `plan(ctx): Promise<{ nodeIds: string[]; pageIds: string[]; summary: string; sample: unknown[] }>` to `OperationExecutor` for write ops.
- Modify: `packages/shared/src/types.ts`
- Modify: `packages/bridge-plugin/src/code.ts`
- Create: `packages/mcp-server/src/plans.ts`
- Modify: `packages/mcp-server/src/server.ts`
- Modify: `packages/mcp-server/src/agent/protocol.ts`: `HandoverState.plans?`, which closes Plan 1 Ruling 5.
- Test: `packages/bridge-plugin/src/__tests__/plan-apply.test.ts`
- Test: `packages/mcp-server/src/__tests__/plans.test.ts`
- Test: `packages/mcp-server/src/__tests__/handover-plans.test.ts`

**Interfaces:**
- **Plugin flow:** a write `run_operation` without `params._apply`:
  1. runs `plan(ctx)`;
  2. if `nodeIds.length > 25 || pageIds.length > 1`, returns `{ _plan: { nodeIds, pageIds, summary, sample (≤ 5), fingerprint } }` without mutating, where `fingerprint` hashes the current values of the op's `touches` on `nodeIds`;
  3. otherwise applies at once.
- **Apply:** with `params._apply = { fingerprint }`, the plugin re-plans and recomputes the fingerprint. On a mismatch it returns `PLAN_STALE: <n> nodes changed since the plan (e.g. <first id>)`. Otherwise it applies, with a forced checkpoint.
- **Server:**
  ```ts
  class PlanStore {
    create(sessionId, fileId, op, params, plan): string;
    take(planId, sessionId): Plan | "expired" | "missing";
    export(): Plan[];
    import(plans): void;
  }
  ```
  - `plan_id` = `"plan_" + 8 hex`.
  - Plans are kept for 600 000 ms.
- **`run_operation`:**
  - Gains an optional `plan_id` (the name may be omitted when `plan_id` is given).
  - Its result for a planned write is `{ plan_id, summary, counts: {nodes, pages}, sample, _hint: "Review, then run_operation({ plan_id }) to apply." }`.
- **Out of scope:** `execute_figma` is not planned (arbitrary code has no dry run). It gets a checkpoint plus a journal instead. *(Controller call, listed for Dimi.)*

- [ ] **Step 1: Write the failing tests.**
  - `plan-apply.test.ts`, using `rename_layers` over 30 mock nodes:
    - The first call returns `_plan` with `nodeIds.length === 30`, and no names have changed.
    - The apply with the matching fingerprint renames all 30.
    - Change one node's name after planning → the apply returns `PLAN_STALE` and renames none.
    - 10 nodes on one page → applies at once with no `_plan`.
    - 3 nodes on 2 pages → `_plan`.
  - `plans.test.ts`:
    - `take` within 10 min → the plan.
    - At 600 001 ms → `"expired"`.
    - A different session's `take` → `"missing"`.
    - A second `take` → `"missing"` (single use).
  - `handover-plans.test.ts`: plans created on the old daemon are applied through the new daemon after a handover. Extend the existing handover integration fixture and its ports.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- plan-apply && npm test -w packages/mcp-server -- plans handover-plans`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep `dry_run` on `remove_hidden`/`round_values` working as before; `dry_run:false` then goes through the plan gate.
- [ ] **Step 4:** Run `npm test` (all workspaces). Expected: PASS.
- [ ] **Step 5:** Commit: `feat(writes): plan-then-apply for bulk writes, plans survive handover`.

### Task 9: `revert` and `journal` ops

**Files:**
- Create: `packages/bridge-plugin/src/operations/journal-ops.ts`: `revert` (kind `write`, `touches`: all of `JOURNALED_PROPS` plus `"remove"`) and `journal` (kind `read`).
- Modify: `packages/shared/src/operation-kinds.ts`
- Modify: `packages/bridge-plugin/src/operations/index.ts`
- Test: `packages/bridge-plugin/src/operations/__tests__/revert.test.ts`

**Interfaces:**
- **`journal({ all_sessions?: boolean, limit?: number = 10 })`** returns `{ entries: Array<{ id, sessionLabel, op, at, nodes: number, created: number, removed: number, checkpoint, partial, truncated }> }`.
- **`revert({ entry?: string, last?: number = 1 })`:**
  - Reverts the given entry, or the calling session's last N, newest first.
  - Returns `{ restored: number, skipped: Array<{ id, reason: "changed by someone since" | "no longer exists" }>, removed_created: number, manual: Array<{ what: string, checkpoint: string | null }> }`.
  - A reverted entry is marked `reverted: true`, so a second revert of it is a no-op with `_note`.
- **Exempt:** `revert` itself is not journaled and not planned. *(Controller call.)*

- [ ] **Step 1: Write the failing tests.**
  - `revert` after `set_fills` on 3 nodes restores all 3.
  - The human changed node 2's fills after the write → nodes 1 and 3 are restored, and node 2 is in `skipped` with `"changed by someone since"`.
  - Node 3 was deleted → `"no longer exists"`, with no throw.
  - Revert of `create_frame` removes the frame if unchanged, and keeps it (skipped) if renamed since.
  - Revert of `delete_node` → `manual` names the checkpoint.
  - A truncated entry → `manual` names the checkpoint, with nothing restored.
  - Reverting the same entry twice → the second has `restored: 0` and `_note`.
  - `journal` lists newest first.
  - `all_sessions: false` hides other sessions' entries.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- revert`. Expected: FAIL.
- [ ] **Step 3:** Implement. Compare values with a deep-equal over JSON clones.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(ops): revert and journal ops`.

### Task 10: Plugin panel session rows

**Files:**
- Modify: `packages/shared/src/protocol.ts`: add `SessionsMessage` to `ServerToPluginMessage`.
- Modify: `packages/mcp-server/src/WebSocketPluginBridge.ts`: broadcast on session attach/detach/target change, op start/end, and journal commit.
- Modify: `packages/bridge-plugin/src/ui-entry.ts`
- Modify: `packages/bridge-plugin/src/ui/render-ui.ts`
- Modify: `packages/bridge-plugin/ui.html`
- Test: `packages/bridge-plugin/src/__tests__/ui/session-rows.test.ts`
- Test: `packages/mcp-server/src/__tests__/sessions-broadcast.test.ts`

**Interfaces:**
- **Produces:**
  ```ts
  SessionsMessage {
    type: "SESSIONS";
    sessions: Array<{ label: string; targetsThisFile: boolean; activity: string | null }>;
    lastEdit: { label: string; at: string; revertable: boolean } | null;
  }
  ```
  - It is sent per file socket, so `targetsThisFile` is computed per file.
  - `activity` is `"<op>"` while running, otherwise `"idle"`.
- **Renders**, following spec 6.12:
  - one row per session: `●` when it targets this file, `○` otherwise, then the label, then `activity · target: <file>` or `not targeting this file`;
  - a footer: `Last edit: <label> · <relative time> · revertable`.
  - The existing status pill and banners are unchanged.

- [ ] **Step 1: Write the failing tests.**
  - `session-rows.test.ts` (happy-dom): a `SESSIONS` payload with 3 sessions renders 3 rows. The targeting one starts with `●`; the others say `not targeting this file`.
  - `lastEdit` 2 min ago renders `· 2 min ago · revertable`.
  - `lastEdit: null` hides the footer.
  - `sessions-broadcast.test.ts`: attaching a second session sends a `SESSIONS` frame to each connected mock file socket, and `targetsThisFile` differs per file.
- [ ] **Step 2:** Run `npm test -w packages/bridge-plugin -- session-rows && npm test -w packages/mcp-server -- sessions-broadcast`. Expected: FAIL.
- [ ] **Step 3:** Implement. Escape labels as text, never `innerHTML`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(plugin): session rows and last edit in the panel`.

### Task 11: Docs, skill, ops reference, automated acceptance

**Files:**
- Modify: `.claude/rules/adding-operations.md`. A new op must:
  - declare `kind`/`touches`;
  - add `plan()` if it is a write;
  - be listed in `operation-kinds.ts`.
- Modify: `packages/claude-plugin/skills/pluginos-figma/SKILL.md`. Add one line each on `plan_id` apply, `revert`/`journal`, `reveal` only on request, and `readOnly` for inspections. Stay under 1150 tokens.
- Regenerate: `packages/claude-plugin/skills/pluginos-figma/references/operations.md` via sync-ops.
- Modify: `INSTALL.md`: a short "Undo agent changes" section covering `revert`, checkpoints and `PLUGINOS_CHECKPOINTS=off`.
- Test: `packages/mcp-server/src/__tests__/safe-writes.integration.test.ts`. Spec acceptance tests 7 and 8, run end to end through a real daemon and a mock plugin socket, using that file's own ports.

- [ ] **Step 1: Write the integration test.**
  - **Test 7:** `execute_figma` calling `figma.setCurrentPageAsync(p)` returns an error starting with `PLUGINOS_FOCUS_GUARD`.
  - **Test 8:** write, then a simulated human edit on one node, then `revert` → that node is in `skipped`, and the others are reported restored.
  - The mock plugin runs the real `code.ts` handler against `mock-figma.ts` (Task 4).
- [ ] **Step 2:** Run `npm run sync-ops -w packages/claude-plugin && npm run check`. Expected: exit 0, with the full output pasted into the report. The skill-budget check passes.
- [ ] **Step 3:** Commit: `docs: safe writes in skill, rules and install guide; acceptance tests 7-8`.

### Task 12: Beta and manual acceptance (needs Dimi)

- [ ] **Step 1:** Open the PR to `main`; its body claims only verified facts. After the merge, with Dimi's OK:
  1. a bump PR via `npm run release:prerelease -w packages/mcp-server` (→ `1.0.0-beta.3`);
  2. merge it;
  3. tag `v1.0.0-beta.3`;
  4. fast-forward `release`.
- [ ] **Step 2: Dimi runs on his Mac, with the 1.x bridge re-imported:**
  - **Spec test 12:** the agent edits page 3 of a file while Dimi edits page 1; his page, selection and viewport don't change.
  - **Bulk:** `rename_layers` on a page with > 25 layers returns a plan. Apply it, then `revert` it.
  - **Panel:** with two sessions (Claude and Steve) on two files, each file's panel marks its own session `●`.
  - **Version history:** a checkpoint titled `PluginOS · … · …` appears.
- [ ] **Step 3:** Record the results in `docs/superpowers/research/2026-12-xx-plan2-acceptance.md` (`git add -f`). Any failure becomes a bug task before Plan 3.
