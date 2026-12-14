---
paths:
  - "packages/bridge-plugin/src/operations/**"
---

# Adding a New Operation

1. Create file in `packages/bridge-plugin/src/operations/`
2. Call `registerOperation({ manifest: {...}, execute: async (ctx: OperationContext) => {...} })`
   - `ctx.nodes` — pre-resolved SceneNodes (respects `scope` param: `"selection"` or `"page"`; for ops in `DESCEND_OPS` (the scan ops, `list_fonts`, `extract_palette` and the cleanup writes in `DESCEND_WRITE_OPS`: `remove_hidden`, `round_values`, `rename_layers`, `populate_text`, `normalize_effects`) a selection or `node_ids` also includes every node inside the targets, while other ops get exactly the targets)
   - `ctx.figma` — Figma API reference
   - `ctx.params` — raw operation params
   - `ctx.MAX_RESULTS` — standard result cap (200)
3. Import the file in `operations/index.ts`
4. Rebuild bridge-plugin — agent discovers it via `list_operations`
5. Regenerate the ops reference: `npm run sync-ops -w packages/claude-plugin`
6. Declare `kind` (`"read"` or `"write"`) in the manifest, and for a write the `touches` list (from `JOURNALED_PROPS`, plus `"create"`/`"remove"`). Journaling and plans use it. Ops that must not be journaled themselves set `journaled: false`; ops with no node scope set `nodeScope: false`.
7. A write op that can touch many nodes defines `plan()` so the dispatcher can return a plan above the bulk threshold (more than 25 nodes or more than 1 page). `revert` and `checkpoint` define none.
8. List the op in `packages/shared/src/operation-kinds.ts` (`READ_ONLY_OPS` or `MUTATING_OPS`); a test fails if a registered op is in neither. An unlisted op is treated as a write.
9. Never call `figma.setCurrentPageAsync`, assign `figma.currentPage`, set `figma.viewport`, or assign `selection` in an op (only `reveal` may), and never call `figma.loadAllPagesAsync`.
10. A page-wide read that can be slow wraps its node loop in `budgetedScan` (`operations/budget.ts`): it honours `start` and `scan_budget_ms` (clamped to `SCAN_BUDGET_MS`, 22 s), checks every `SCAN_CHECK_INTERVAL` (2000) nodes, and returns `partial` and `next_offset`. Report progress with `ctx.progress(done, total, message)` and stop early when `ctx.isCancelled()`.
11. An op that returns an image returns `_image: { data, mimeType }` (base64; see `screenshot.ts`, default longest side 800 px, 100-1600); the server turns it into MCP image content.
12. Op kinds live in per-group files under `packages/shared/src/kinds/` (e.g. `editors.ts`); list the op in the right group file, not only in `operation-kinds.ts`.
13. A manifest may declare `editors` (a subset of `figma`, `figjam`, `slides`, `buzz`); an op without it runs in Figma Design only. The dispatcher returns `unsupported_editor` for the wrong editor.
14. An op that depends on a newer or gated API (Motion, shaders, Enterprise features) feature-detects at runtime and returns `unsupported("reason")` (from `operations/support.ts`) instead of throwing.
15. An op that produces a file returns `_file: { data (base64), mimeType, name }`; the daemon writes it under its exports dir and returns `file: { path, bytes, mimeType }` (`export_motion`).
16. A write with `journaled: false` that must still be plan-gated and get the session checkpoint before it runs sets `checkpoint: true` in the manifest (only the journal entry is skipped).
