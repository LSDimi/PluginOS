---
paths:
  - "packages/bridge-plugin/src/operations/**"
---

# Adding a New Operation

1. Create file in `packages/bridge-plugin/src/operations/`
2. Call `registerOperation({ manifest: {...}, execute: async (ctx: OperationContext) => {...} })`
   - `ctx.nodes` — pre-resolved SceneNodes (respects `scope` param: `"selection"` or `"page"`)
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
