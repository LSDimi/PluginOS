# PluginOS 1.0 Plan 4: New Surfaces, Editors and Saved Recipes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the remaining 1.0 operations (Draw, Motion, Shaders, grid/slots, variables, docs), FigJam/Slides/Buzz support and saved recipes, so 1.0.0 has its full feature set.

**Architecture:** Task 1 lays the shared foundation (typings 1.143, new categories, journal props, per-group op-kind files, empty op modules, the `editors` manifest field, helpers). Tasks 2–8 then run in parallel, each owning its own files. Task 9 integrates generated files, README and docs. Recipes and the exported-file path live in the daemon (mcp-server); all new ops live in the bridge plugin.

**Tech Stack:** TypeScript (strict), Figma Plugin API via `@figma/plugin-typings` 1.143.0, Vitest 4, MCP SDK 1.32.1, webpack (plugin), tsup (server).

**Spec:** `docs/superpowers/specs/2026-12-08-pluginos-v1-design.md` sections 6.9 (new and changed operations, editors, prelude helpers, typings) and 6.10 (saved recipes). Recon: `.superpowers/sdd/plan-4-api-recon.md` (exact Figma API names, d.ts line refs) and `.superpowers/sdd/plan-4-code-recon.md` (code map). Implementers read the recon sections for their surface.

## Global Constraints

- Typings: `@figma/plugin-typings` `^1.143.0` (locked 1.143.0). "Any API missing from 1.143 is cut from 1.0, not stubbed." Every new-surface op also feature-detects at runtime and returns `{ error: "unsupported", reason, _hint }` (via `unsupported()` from Task 1) instead of throwing when the API is absent or runtime-gated (Motion, shaders, Enterprise-only extended collections, Dev-Mode-only measurement writes).
- Error codes lead: every op error is `{ error: "<snake_code>", ... , _hint }`; never a bare string.
- Never move the user: no `figma.setCurrentPageAsync`, `currentPage =`, `viewport` writes or `selection =` in any op file (only `reveal.ts`); never `figma.loadAllPagesAsync` (use `page.loadAsync`). `no-focus-calls.test.ts` enforces it.
- Writes: `kind: "write"` with `touches` from `JOURNALED_PROPS` (+ `"create"`/`"remove"`); call `ctx.journal?.before(node, prop)` before each change and `ctx.journal?.created(id, node)` after each create; a change the journal cannot capture is reported with `ctx.journal?.untracked?.("<what>")` (goes to the entry's `notJournaled`, revert names the checkpoint). Every write that can touch more than one node defines `plan()` (bulk threshold: more than 25 nodes or more than 1 page). End writes with `figma.commitUndo()`.
- Page-wide read scans: `defaultScope: "selection"`, params `scope`, `node_ids`, `confirm`, `start: START_PARAM`; node loop in `budgetedScan`; add the name to `GUARDED_OPS`; `ctx.progress` and `ctx.isCancelled()` honoured.
- Params: `ParamDef.type` is only `string | number | boolean | string[]`. Structured input (keyframes, shader properties, Buzz rows) is a JSON string parsed with `parseJsonParam` (Task 1); a parse failure returns `{ error: "invalid_param", param, reason, _hint }`.
- Bridge code targets ES2015 with lib ES2017: no `Object.fromEntries`, `Array.prototype.flat`, `String.prototype.replaceAll`.
- Results stay under the 48 KB cap: lists capped at `ctx.MAX_RESULTS` (200) with a total count.
- Editors: manifest `editorType` becomes `["figma", "figjam", "slides", "buzz"]`; Dev Mode is out of scope for 1.0.
- Recipes: stored in `stateDirV1()/recipes/` as `<name>.js` + `<name>.json`; never written into Figma files; run through the execute_figma path with the same guards, queue and journal.
- Tests: new integration tests use ports 9890–9899 only (never 9499–9510). Commit messages are Conventional Commits with NO `Co-Authored-By` or other attribution lines. Never push.
- Do not touch version fields, `README.md`, `CHANGELOG.md`, `packages/claude-plugin/skills/pluginos-figma/references/operations.md` or its snapshot except in Task 9.

## Review Focus

1. An op runs where its API is missing or runtime-gated (Motion off for the user, no shaders, non-Enterprise team): the op returns `unsupported` with a reason; nothing throws, nothing half-changes. Tests: every new-surface module has a "missing API returns unsupported" test (Tasks 2–6).
2. An op is called in the wrong editor (FigJam op from a Figma design file, or a Figma-only op from FigJam): `list_operations` hides it and `run_operation` returns `unsupported_editor` before touching any API. Tests: Task 6.
3. A new write over more than 25 nodes: returns a plan, changes nothing. Tests: one bulk-plan test per new multi-node write (Tasks 2–6).
4. A saved recipe named like a built-in op, or with path characters, or with lint errors: rejected; recipe params reach the code as JSON data, never interpolated. Tests: Task 7.
5. `export_motion` on a frame that is not top-level, has no animation, or exports more than the size cap: a coded error; the file only ever lands under the daemon's exports dir. Tests: Tasks 3 and 7.

---

### Task 1: Foundation (serial, before Tasks 2–8)

**Files:**
- Modify: `packages/bridge-plugin/package.json`, `package-lock.json` (typings `^1.143.0`)
- Modify: `packages/shared/src/types.ts`, `packages/shared/src/categories.ts` (categories `draw`, `motion`, `shaders`; `JOURNALED_PROPS`; `OperationManifest.editors`; `EDITORS_FEATURE`)
- Create: `packages/shared/src/kinds/{draw,motion,shaders,variables,layout,docs,editors}.ts`; Modify: `packages/shared/src/operation-kinds.ts` (spread the group arrays)
- Modify: `packages/bridge-plugin/src/journal/*`, `packages/bridge-plugin/src/operations/journal-ops.ts` as needed for the new props
- Create: `packages/bridge-plugin/src/operations/support.ts`
- Create: empty modules `packages/bridge-plugin/src/operations/{draw,motion,shaders,variables-ext,layout-grid,docs-ops,editors-ops}.ts` (a header comment only); Modify: `operations/index.ts` (import each, appended at the end)
- Modify: `packages/claude-plugin/scripts/sync-ops.ts` (`order` array gains `draw`, `motion`, `shaders`, and `collab`)
- Test: `packages/bridge-plugin/src/operations/__tests__/support.test.ts`, journal tests for the new props, existing `operation-kinds.test.ts`

**Interfaces:**
- Produces (shared): `OperationCategory` adds `"draw" | "motion" | "shaders"` with descriptions `draw: "Strokes, brushes, effects, repeats, patterns and text on a path"`, `motion: "Animation styles, keyframes, staggers and motion export (Figma Motion)"`, `shaders: "Shader fills and effects"`. `OperationManifest.editors?: EditorType[]` (undefined means `["figma"]`). `OperationManifest.checkpoint?: true`: a write with `journaled: false` and `checkpoint: true` gets the same per-session checkpoint as journaled writes before it runs (dispatcher change; `operation-kinds.test.ts` accepts `touches: []` for it). `EDITORS_FEATURE = "editors"` (Task 6 adds it to the status features).
- Produces (shared kinds): each `kinds/<group>.ts` exports `export const <GROUP>_READ: readonly string[] = []`, `<GROUP>_WRITE`, `<GROUP>_DRY_RUN` (GROUP = DRAW, MOTION, SHADERS, VARIABLES, LAYOUT, DOCS, EDITORS); `operation-kinds.ts` spreads them into `READ_ONLY_OPS`, `MUTATING_OPS`, `DRY_RUN_OPS`. Tasks 2–6 fill only their own group file.
- Produces (bridge `operations/support.ts`):
  - `unsupported(reason: string): { error: "unsupported"; reason: string; _hint: string }` (`_hint`: "This Figma feature is not available in this file or account: <reason>").
  - `parseJsonParam<T>(value: unknown, param: string): { ok: true; value: T } | { ok: false; error: { error: "invalid_param"; param: string; reason: string; _hint: string } }` (undefined and non-string inputs are `ok: false` with reason "expected a JSON string").
  - `ALL_EDITORS: EditorType[] = ["figma", "figjam", "slides", "buzz"]`.
  - `hasApi(obj: unknown, ...path: string[]): boolean` (true when every member along the path exists; e.g. `hasApi(figma, "motion", "figmaAnimationStyles")`).
- Produces (journal): `JOURNALED_PROPS` gains, each with capture, restore and fingerprint support: `"strokeWeight"`, `"cornerRadius"`, `"complexStrokeProperties"`, `"variableWidthStrokeProperties"`, `"effectStyleId"` (restore via `setEffectStyleIdAsync`), `"gridRowCount"`, `"gridColumnCount"`, `"gridRowGap"`, `"gridColumnGap"`. Animation state is NOT journaled: motion writes report it with `untracked`.

- [ ] **Step 1:** Bump typings: `npm install -w packages/bridge-plugin @figma/plugin-typings@^1.143.0`; run `npm run typecheck`; fix any break (recon: only `createAutoLayout` was removed; unused). Commit `chore(plugin): bump plugin typings to 1.143.0`.
- [ ] **Step 2: Failing tests** — dispatcher: a test op registered with `kind: "write", journaled: false, checkpoint: true, touches: []` gets a checkpoint before it runs and no journal entry. In `support.test.ts`: `unsupported("x")` has `error: "unsupported"`, `reason: "x"`, a `_hint` containing "x"; `parseJsonParam('[1,2]', "k")` is `{ ok: true, value: [1, 2] }`; `parseJsonParam("{", "k").ok === false` with `error.error === "invalid_param"` and `error.param === "k"`; `parseJsonParam(undefined, "k").ok === false`; `hasApi({ a: { b: () => 1 } }, "a", "b") === true`, `hasApi({}, "a") === false`, `hasApi(undefined, "a") === false`. Journal: for each new prop, a journaled write then `revert` restores the before-value on the mock node (extend `mock-figma` nodes as needed); `effectStyleId` restore calls `setEffectStyleIdAsync`.
- [ ] **Step 3:** Run `npm test -w packages/bridge-plugin`; expect the new tests to FAIL.
- [ ] **Step 4:** Implement categories, kinds files, `operation-kinds.ts` spreads, `support.ts`, journal props, the seven empty modules and their imports, `sync-ops.ts` `order`. `npm run build:shared`.
- [ ] **Step 5:** `npm run check` exits 0 (the empty modules register nothing; op count stays 35).
- [ ] **Step 6:** Commit `feat(shared): lay the Plan 4 foundation for new surfaces`.

### Task 2: Draw ops (`operations/draw.ts`, `kinds/draw.ts`)

**Files:** Modify `packages/bridge-plugin/src/operations/draw.ts`, `packages/shared/src/kinds/draw.ts`, `packages/bridge-plugin/src/operations/context.ts` (GUARDED_OPS add `audit_strokes`, `audit_effects`). Test `packages/bridge-plugin/src/operations/__tests__/draw.test.ts`.

**Interfaces:** Consumes Task 1 `unsupported`, `parseJsonParam`, `hasApi`, journal props. API names: recon "Draw" table.

All in category `draw`, `editors` undefined (Figma only).

| Op | Kind | Params | Behaviour / returns |
|---|---|---|---|
| `audit_strokes` | read, guarded | scope, node_ids, confirm, start | Nodes with strokes: `{ total_nodes, strokes: [{ nodeId, nodeName, type: "basic" \| "dynamic" \| "stretch" \| "scatter", variable_width: boolean, weight }], counts: { basic, dynamic, stretch, scatter, variable_width }, summary, ...partialFields }`. Nodes lacking `complexStrokeProperties` count as basic. |
| `audit_effects` | read, guarded | scope, node_ids, confirm, start | Per node cost: BACKGROUND_BLUR 3, SHADER 3, LAYER_BLUR 2, NOISE 2, TEXTURE 2, any shadow 1; progressive blur +1. `{ counts_by_type, heavy: [{ nodeId, nodeName, types, cost }] (cost >= 4), unstyled: <nodes with effects but no effectStyleId>, summary }`. |
| `apply_stroke_style` | write, touches `complexStrokeProperties`, `variableWidthStrokeProperties` | node_ids (required), preset: `"basic" \| "taper" \| "taper_both" \| "brush_stretch" \| "brush_scatter"`, brush_name? | Loads brushes once (`figma.loadBrushesAsync`) for brush presets; brush by name or the first available. Missing API → `unsupported`. `plan()` via `planOver`. Returns `{ updated, preset, brush? }`. |
| `normalize_effects` | write (DRY_RUN: read unless `dry_run: false`), touches `effectStyleId` | scope, node_ids, name_prefix (default `"Effect/"`), dry_run (default true) | Groups nodes whose effects are equal (JSON compare after rounding numbers to 2 decimals) and have no `effectStyleId`; groups of 2+ get an existing local effect style with equal effects or a new one `<prefix><n>`; nodes bound with `setEffectStyleIdAsync`. Dry run returns `{ groups: [{ effects_summary, nodes, style: "existing:<name>" \| "new:<name>" }] }` and changes nothing. `plan()` over the nodes to bind. |
| `create_repeat` | write, touches `create` | node_ids (required, same parent), type: `"linear" \| "radial"` (default linear), count (2–100, default 3), spacing (linear, px, default 16), radius? (radial) | `figma.transformGroup(nodes, parent, index, [modifier])`; journal `created(group.id)`. Different parents → `{ error: "invalid_param", param: "node_ids" }`. Returns `{ groupId, type, count }`. |
| `apply_pattern` | write, touches `fills`, `strokes` | node_ids (required), source_node_id (required), target: `"fill" \| "stroke"` (default fill), tile: `"rect" \| "hex_h" \| "hex_v"` (default rect), scale (default 1), spacing (default 0) | Replaces fills (or strokes) with one `PatternPaint` via `setFillsAsync`/`setStrokesAsync`. `plan()`. Returns `{ updated }`. |
| `create_text_path` | write, touches `create` | node_id (required, a VECTOR), text (required), font_size (default 16) | `figma.createTextPath(vector, 0, 0)`; loads `{ family: "Inter", style: "Regular" }`; sets characters and size. Non-vector → `{ error: "invalid_param", param: "node_id" }`. Returns `{ nodeId }`. |

- [ ] **Step 1: Failing tests** in `draw.test.ts` (mock figma per recon Pattern A/C): each op's happy path; `audit_effects` costs a BACKGROUND_BLUR + shadow node at 4 and lists it as heavy; `apply_stroke_style` with no `loadBrushesAsync` on figma returns `error: "unsupported"` for `brush_stretch`; `normalize_effects` default dry run changes no node and returns one group for two equal-effect nodes; with `dry_run: false` both nodes get the same style id and the journal saw `effectStyleId`; `apply_stroke_style` over 26 node_ids through `dispatchRunOperation` returns `_plan` and changes nothing; `create_repeat` with nodes of two parents returns `invalid_param`; `create_text_path` on a RECTANGLE returns `invalid_param`.
- [ ] **Step 2:** Run `npx vitest run src/operations/__tests__/draw.test.ts` in `packages/bridge-plugin`; expect FAIL.
- [ ] **Step 3:** Implement the seven ops in `draw.ts`; fill `kinds/draw.ts` (`DRAW_READ`: audit_strokes, audit_effects; `DRAW_WRITE`: the five writes; `DRAW_DRY_RUN`: normalize_effects); add the two audits to `GUARDED_OPS`. `npm run build:shared`.
- [ ] **Step 4:** Run `npm test -w packages/bridge-plugin`; all pass.
- [ ] **Step 5:** Commit `feat(ops): add Draw operations`.

### Task 3: Motion ops (`operations/motion.ts`, `kinds/motion.ts`)

**Files:** Modify `packages/bridge-plugin/src/operations/motion.ts`, `packages/shared/src/kinds/motion.ts`, `operations/context.ts` (GUARDED_OPS add `audit_motion`, `lint_motion`). Test `__tests__/motion.test.ts`.

**Interfaces:** Consumes Task 1 helpers. Produces the `_file` result contract consumed by Task 7: an op returns `_file: { data: string /* base64 */, mimeType: string, name: string /* file name without directory, e.g. "Hero.mp4" */ }`. API names: recon "Motion" table.

Category `motion`, Figma only. Every op first checks `hasApi(figma, "motion")` and, for node-level writes, `typeof node.applyAnimationStyle === "function"`; otherwise `unsupported("Figma Motion is not enabled for this account or file")`. 

| Op | Kind | Params | Behaviour / returns |
|---|---|---|---|
| `audit_motion` | read, guarded | scope, node_ids, confirm, start | `{ animated_nodes: [{ nodeId, nodeName, styles: n, tracks: n, duration_ms, easing, easing_bound: boolean, top_level: boolean }], counts: { animated, unbound_easing, top_level }, summary }`. `top_level` = parent is the page. |
| `lint_motion` | read, guarded | scope, node_ids, confirm, start, max_duration_ms (default 1000) | Issues `[{ nodeId, nodeName, rule, detail }]` with rules `duration_over_max`, `easing_not_bound`, `linear_easing`, `too_many_tracks` (> 3). |
| `apply_animation_style` | write, `journaled: false, checkpoint: true, touches: []` | node_ids (required), style (required: style id or name from `figma.motion.figmaAnimationStyles()`), duration_ms?, delay_ms? | Applies the style (`applyAnimationStyle(styleId, { duration: s, timelineOffset: s })`, seconds). Unknown style → `{ error: "invalid_param", param: "style", _hint: <up to 10 available names> }`. `plan()`. Returns `{ updated, styleId }`. |
| `create_stagger` | write (as above) | node_ids (required; order = stagger order), style (required), step_ms (default 80), duration_ms? | Applies the style to node i with `timelineOffset = i * step`. When `node_ids` is one TEXT node and a `TextStagger` style exists, applies that natively. `plan()`. Returns `{ updated, step_ms }`. |
| `set_keyframes` | write (as above) | node_id (required), field (required, a `KeyframeField` name per recon), keyframes (required JSON string `[{ "t": <ms>, "value": <number> }, ...]`, 2+ items, ascending t), easing (default `"EASE_IN_AND_OUT"`) | `applyManualKeyframeTrack(field, track)`; bad JSON / fewer than 2 / unsorted → `invalid_param`. Returns `{ nodeId, field, keyframes: n }`. |
| `export_motion` | read, `nodeScope: false` | node_id (required), format: `"mp4" \| "gif" \| "webm"` (default mp4), fps (12, 24, 30, 60; default 24), quality (`"LOW" \| "MEDIUM" \| "HIGH"`, default MEDIUM), max_size (default 800, clamp 100–1600) | Requires `ctx.imagesSupported` (else `daemon_too_old` as in `screenshot.ts`). Node missing → `not_found`; parent not a page → `not_top_level`; no animation → `not_animated`. `exportAsync({ format: "MP4" \| "GIF" \| "WEBM", ... })`; bytes over 50 MB (`52428800`) → `export_too_large`. Base64 in 0x7ffe chunks (as screenshot). Returns `{ node_id, name, format, bytes, _file: { data, mimeType: "video/mp4" \| "image/gif" \| "video/webm", name: "<node name>.<ext>" } }`. |

Motion writes are not journaled (animation state has no faithful restore in the API); they set `journaled: false, checkpoint: true, touches: []`, so the user can always restore the checkpoint taken before them.

- [ ] **Step 1: Failing tests** in `motion.test.ts`: with no `figma.motion`, each of the six ops returns `error: "unsupported"`; `audit_motion` reports one animated top-level frame with unbound easing; `lint_motion` flags a 1500 ms animation as `duration_over_max`; `apply_animation_style` with an unknown style returns `invalid_param` naming available styles; `create_stagger` over 3 nodes with step 100 sets offsets 0, 0.1, 0.2 s; `set_keyframes` with `"[{\"t\":0}]"` returns `invalid_param`; `export_motion` on a child frame returns `not_top_level`, on a top-level animated frame returns `_file.mimeType === "video/mp4"` and `bytes` equal to the mock's byte length, with `imagesSupported: false` returns `daemon_too_old`, and with a 52428801-byte mock returns `export_too_large`; `apply_animation_style` over 26 node_ids via `dispatchRunOperation` returns `_plan`.
- [ ] **Step 2:** Run the test file; expect FAIL.
- [ ] **Step 3:** Implement; fill `kinds/motion.ts` (`MOTION_READ`: audit_motion, lint_motion, export_motion; `MOTION_WRITE`: the three writes). `npm run build:shared`.
- [ ] **Step 4:** `npm test -w packages/bridge-plugin` passes.
- [ ] **Step 5:** Commit `feat(ops): add Motion operations`.

### Task 4: Shaders and variables (`operations/shaders.ts`, `operations/variables-ext.ts`)

**Files:** Modify those two modules, `packages/shared/src/kinds/shaders.ts`, `kinds/variables.ts`, `operations/context.ts` (GUARDED_OPS add `audit_shader_usage`, `library_variable_coverage`). Tests `__tests__/shaders.test.ts`, `__tests__/variables-ext.test.ts`.

**Interfaces:** Consumes Task 1 helpers. API names: recon "Shaders" and "Variables" tables.

| Op | Category | Kind | Params | Behaviour / returns |
|---|---|---|---|---|
| `list_shaders` | shaders | read, `nodeScope: false` | type? (`"effect" \| "fill"`) | `figma.listAvailableShaders()` → `{ shaders: [{ id, name, type, imported, properties: [{ name, type, default? }] }], total }`. Missing API → `unsupported`. |
| `apply_shader` | shaders | write, touches `effects`, `fills` | node_ids (required), shader_id (required), target? (`"effect" \| "fill"`; default from the shader's type), properties? (JSON string object `{ "<propName>": value }`) | `importShaderById` first; appends one SHADER effect (or replaces fills with one SHADER fill); unknown property names → `invalid_param` listing valid names. `plan()`. Returns `{ updated, shader: name }`. |
| `audit_shader_usage` | shaders | read, guarded | scope, node_ids, confirm, start | `{ shaders: [{ id, name?, uses, nodes: [nodeId...] (max 20 each) }], total_uses, summary }` over effects, fills and strokes of type SHADER. |
| `audit_theme_overrides` | tokens | read, `nodeScope: false` | none | Local collections with `isExtension`: `{ collections: [{ name, parent, modes, overridden: n, overrides: [{ variable, mode }] (max 50) }] }`; none → `{ collections: [], _hint: "No extended collections in this file (extended collections need an Enterprise plan)." }`. |
| `library_variable_coverage` | tokens | read, guarded | scope, node_ids, confirm, start | Classifies every `boundVariables` binding as `local` or `library` (via `variable.remote`) and counts raw (unbound) fills, strokes, spacing and radius values: `{ bound_library, bound_local, unbound, by_library: [{ library, uses }], summary }`. Library names via `figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()` when available; else the collection key. |

- [ ] **Step 1: Failing tests:** `list_shaders` without `listAvailableShaders` → `unsupported`; `list_shaders` lists a mock fill shader; `apply_shader` calls `importShaderById` before setting effects, returns `invalid_param` for an unknown property name, and returns `_plan` for 26 nodes via `dispatchRunOperation`; `audit_shader_usage` counts two nodes using one shader; `audit_theme_overrides` with no extension collections returns the Enterprise `_hint`; with one extension collection lists its overrides; `library_variable_coverage` counts one remote binding, one local binding and one raw fill.
- [ ] **Step 2:** Run both test files; expect FAIL.
- [ ] **Step 3:** Implement; fill `kinds/shaders.ts` (READ: list_shaders, audit_shader_usage; WRITE: apply_shader) and `kinds/variables.ts` (READ: audit_theme_overrides, library_variable_coverage). `npm run build:shared`.
- [ ] **Step 4:** `npm test -w packages/bridge-plugin` passes.
- [ ] **Step 5:** Commit `feat(ops): add shader and variable operations`.

### Task 5: Grid, slots and docs (`operations/layout-grid.ts`, `operations/docs-ops.ts`)

**Files:** Modify those two modules, `kinds/layout.ts`, `kinds/docs.ts`, `operations/context.ts` (GUARDED_OPS add `audit_grid_layouts`, `audit_slots`, `export_annotations`). Tests `__tests__/layout-grid.test.ts`, `__tests__/docs-ops.test.ts`.

**Interfaces:** Consumes Task 1 helpers and the grid journal props. API names: recon "Layout/components" and "Docs" tables.

| Op | Category | Kind | Params | Behaviour / returns |
|---|---|---|---|---|
| `audit_grid_layouts` | layout | read, guarded | scope, node_ids, confirm, start | `{ grids: [{ nodeId, nodeName, rows, columns, row_gap, column_gap }], candidates: [{ nodeId, nodeName, rows, columns }], summary }`. Candidate = a frame with `layoutMode` NONE or wrap auto layout whose 4+ direct children sit on at least 2 distinct row tops and 2 distinct column lefts (tolerance 1 px), with every row having the same count. |
| `convert_to_grid` | layout | write, touches `layoutMode`, `gridRowCount`, `gridColumnCount`, `gridRowGap`, `gridColumnGap` | node_id (required), columns?, rows?, gap? | Without columns/rows, derives them from child positions (the candidate rule); not derivable → `{ error: "not_grid_like", _hint }`. Sets `layoutMode = "GRID"` and the counts and gaps; children keep reading order. Missing grid API → `unsupported`. Returns `{ nodeId, rows, columns }`. |
| `audit_slots` | components | read, guarded | scope, node_ids, confirm, start | `{ slots: [{ nodeId, nodeName, component?, children: n, violations: [...] }], with_violations: n, summary }` from SLOT nodes and `limitViolations`. |
| `fill_slot` | components | write, touches `create` | instance_id (required), slot_name? (default the first slot), source_node_ids (required) | Clones each source node and appends it into the instance's SLOT node (`slot.appendChild`); journal `created` each clone. No slot → `{ error: "no_slot" }`. Missing API → `unsupported`. `plan()` over the clones. Returns `{ slot, added }`. |
| `export_annotations` | annotations | read, guarded | scope, node_ids, confirm, start, format (`"json" \| "markdown"`, default json) | `{ annotations: [{ nodeId, nodeName, label, category?, properties: [type...] }], total, markdown? }`; categories via `figma.annotations.getAnnotationCategoriesAsync()` when present. |
| `generate_spacing_specs` | annotations | read, `defaultScope: "selection"` | scope, node_ids, format (default json) | For each frame in scope: auto-layout padding and item spacing, plus measured gaps between adjacent children along the layout axis (or both axes for non-auto-layout frames, sorted by position), plus existing measurements via `page.getMeasurementsForNode` when present. `{ specs: [{ nodeId, nodeName, padding?, item_spacing?, gaps: [{ between: [a, b], axis, px }], measurements: n }], markdown? }`. No writes (measurement creation is Dev-Mode only and out of scope). |

- [ ] **Step 1: Failing tests:** `audit_grid_layouts` lists one GRID frame and one 2×2 candidate; `convert_to_grid` on the candidate sets GRID with 2 rows, 2 columns and the journal saw `layoutMode`; on a 3-children L-shape returns `not_grid_like`; without grid API returns `unsupported`; `audit_slots` reports a slot with `ABOVE_MAX`; `fill_slot` appends one clone and journals it, returns `no_slot` for an instance without slots, and `_plan` for 26 source nodes via `dispatchRunOperation`; `export_annotations` markdown contains each label; `generate_spacing_specs` reports a 16 px gap between two children 16 px apart.
- [ ] **Step 2:** Run both files; expect FAIL.
- [ ] **Step 3:** Implement; fill `kinds/layout.ts` (READ: audit_grid_layouts, audit_slots; WRITE: convert_to_grid, fill_slot) and `kinds/docs.ts` (READ: export_annotations, generate_spacing_specs). `npm run build:shared`.
- [ ] **Step 4:** `npm test -w packages/bridge-plugin` passes.
- [ ] **Step 5:** Commit `feat(ops): add grid, slot and docs operations`.

### Task 6: Other editors (FigJam, Slides, Buzz)

**Files:** Modify `packages/bridge-plugin/manifest.json` (`editorType`), `operations/registry.ts` (editor filter), `handle-execute.ts` (`__list_operations` passes `figma.editorType`), `dispatch.ts` (gate), `status.ts` (`EDITORS_FEATURE`), `code.ts` and start-up modules (guard Figma-design-only calls), `operations/editors-ops.ts`, `kinds/editors.ts`, and the manifests of existing ops that work in every editor (add `editors: ALL_EDITORS`). Tests `__tests__/editors.test.ts`, `__tests__/editors-ops.test.ts`.

**Interfaces:** Consumes `OperationManifest.editors`, `ALL_EDITORS`, `EDITORS_FEATURE` (Task 1). Produces `listOperations(category?: string, editor?: EditorType)` and `listCategories(editor?: EditorType)` (both filter by `manifest.editors ?? ["figma"]`), and the dispatcher error `{ error: "unsupported_editor", op, editor, _hint: "<op> works in: <editors>." }`.

- Existing ops that get `editors: ALL_EDITORS`: `overview`, `screenshot`, `checkpoint`, `journal`, `revert`, `reveal`, `list_comments`, `reply_comment` (and any other existing op whose code only uses APIs present in every editor; the implementer lists them in the report). Every other existing op stays Figma-only.
- Start-up: the plugin must open and connect in FigJam, Slides and Buzz: file identity, status, checkpoints (`saveVersionHistoryAsync`) and the theme code must not throw there; guard with `hasApi`.

| Op | Category | Editors | Kind | Params | Behaviour / returns |
|---|---|---|---|---|---|
| `audit_deck` | content | slides | read, `nodeScope: false` | min_font_size (default 24) | Slides from `figma.getCanvasGrid()`: `{ slides: n, issues: [{ slideId, slide: <index "row.col">, rule, detail }] }`, rules `empty_slide`, `no_title` (no text node of font size >= 32), `small_text` (< min_font_size). Speaker notes are out of scope (no API). |
| `board_to_table` | data | figjam | write, touches `create` | node_ids? (stickies; default: all stickies in scope), columns (string[], default `["text", "author", "color"]`) | Creates one `figma.createTable(rows + 1, columns.length)` with a header row and one row per sticky, placed to the right of the stickies' bounds; journal `created`. No stickies → `{ error: "no_stickies" }`. Returns `{ tableId, rows }`. |
| `buzz_bulk_fill` | content | buzz | write, touches `create`, `characters` | template_id (required), rows (required JSON string array of objects mapping text-layer names to values), max_rows (default 50) | For each row, duplicates the template via `figma.buzz` APIs per recon, sets matching text layers (fonts loaded first). More rows than max_rows → `invalid_param`. Missing `figma.buzz` → `unsupported`. `plan()` over created frames. Returns `{ created, skipped_fields: [...] }`. |

- [ ] **Step 1: Failing tests** (`editors.test.ts`): with `figma.editorType = "figjam"`, `__list_operations` (all) contains `overview` and `board_to_table` and not `lint_styles`; with `"figma"`, it contains `lint_styles` and not `board_to_table`; `dispatchRunOperation` of `lint_styles` in figjam returns `error: "unsupported_editor"` with `_hint` containing "figma" and never calls the op; the status message `features` includes `"editors"`; `manifest.json` `editorType` equals `["figma", "figjam", "slides", "buzz"]`; plugin start-up code with a figjam mock that lacks `saveVersionHistoryAsync` does not throw. (`editors-ops.test.ts`): `audit_deck` flags an empty slide and a 12 px text; `board_to_table` builds a 3-row table for two stickies with header `text, author, color` and returns `no_stickies` for none; `buzz_bulk_fill` without `figma.buzz` returns `unsupported`, fills two rows' text, and returns `_plan` for 26 rows via `dispatchRunOperation` (with max_rows 30).
- [ ] **Step 2:** Run both files; expect FAIL.
- [ ] **Step 3:** Implement; fill `kinds/editors.ts` (READ: audit_deck; WRITE: board_to_table, buzz_bulk_fill). `npm run build:shared`.
- [ ] **Step 4:** `npm test -w packages/bridge-plugin` passes; `npm run build -w packages/bridge-plugin` succeeds.
- [ ] **Step 5:** Commit `feat(plugin): run in FigJam, Slides and Buzz with editor-aware operations`.

### Task 7: Daemon: exported files and saved recipes (mcp-server only)

**Files:** Create `packages/mcp-server/src/recipes/store.ts`, `packages/mcp-server/src/recipes/ops.ts`, `packages/mcp-server/src/exports.ts`; Modify `packages/mcp-server/src/server.ts` (run_operation routing, list_operations merge, `withFile`), `packages/shared/src/operation-kinds.ts` only to export `SERVER_OPS` (new, separate from the kinds files). Tests `src/recipes/__tests__/store.test.ts`, `src/recipes/__tests__/recipes-tool.test.ts`, `src/__tests__/exports.test.ts`.

**Interfaces:** Consumes the `_file` contract (Task 3), `stateDirV1()`, `runLint`, `wrapScript`, `createExecuteMessage`. Produces:
- `exportsDir(): string` = `join(stateDirV1(), "exports")`; `writeExport(file: { data: string; mimeType: string; name: string }): { path: string; bytes: number; mimeType: string }`: sanitizes `name` to `[A-Za-z0-9._ -]` (others become `_`, max 80 chars, no leading dot), prefixes `YYYYMMDD-HHMMSS-`, writes with `flag: "wx"` (adds `-2`, `-3`... on collision), returns the absolute path. `withFile(raw)` in `server.ts` replaces `_file` with `{ file: { path, bytes, mimeType } }` before the 48 KB cap; applied in `sendOperation` alongside `withImage`.
- `SERVER_OPS = { save_recipe: "write", delete_recipe: "write", list_recipes: "read" } as const` in shared; these names never reach the plugin and need no file target.
- Recipe store (`recipes/store.ts`): `saveRecipe(r: { name: string; description: string; kind: "read" | "write"; params_schema?: string; timeout_ms?: number; code: string; savedBy: string }): void`, `getRecipe(name): Recipe | null`, `listRecipes(): RecipeMeta[]`, `deleteRecipe(name): boolean`. Files `<name>.js` + `<name>.json`, written atomically (tmp + rename). Name rule `^[a-z][a-z0-9_]{2,39}$`; a name in `READ_ONLY_OPS`, `MUTATING_OPS` or `SERVER_OPS` → `name_taken`; code over 65536 bytes → `too_large`; lint errors from `runLint` → `lint_failed` with the messages.
- Routing in `run_operation`: `SERVER_OPS` names are handled in the daemon (params `name, description, kind (default "write"), params_schema?, timeout_ms?, code` for save; `name` for delete). Any other name that is a saved recipe runs through the execute path with `code = "var params = " + JSON.stringify(params ?? {}) + ";\n" + recipe.code`, `readOnly = kind === "read"`, `timeout = clamp(recipe.timeout_ms ?? 30000, 1000, 120000)`, file targeting and the write queue as execute_figma (read vs write by `kind`); result = the execute result plus `recipe: <name>`. A built-in op name always wins over a recipe (cannot happen after save validation, but checked).
- `list_operations`: for `category: "custom"` or `"all"`, the daemon appends `{ name, description, category: "custom", kind, recipe: true, params_schema? }` per recipe to the plugin's list; the no-category reply's `categories` gains `{ name: "custom", count: <recipes>, ... }` when recipes exist. No `tools/list_changed` is sent (recipes are operations, not tools; the six tools never change).

- [ ] **Step 1: Failing tests:** store: save then get round-trips; names `"lint_styles"`, `"save_recipe"`, `"../x"`, `"A"` rejected (`name_taken` / `invalid_name`); 70000-byte code → `too_large`; lint error code → `lint_failed`; files land in `PLUGINOS_STATE_DIR/v1/recipes`. Tool level (mock bridge as in existing server tests): `save_recipe` via `run_operation` needs no connected file; running a saved read recipe sends an execute message with `readOnly: true` whose code starts with `var params = {"n":2};`; a params value `"\"; alert(1); //"` arrives JSON-escaped; `list_operations({category:"custom"})` lists the recipe with `recipe: true`; `delete_recipe` removes both files. Exports: `writeExport({ data: <base64 of 3 bytes>, mimeType: "video/mp4", name: "../../evil.mp4" })` writes inside `exportsDir()` with no `/` from the name; two writes of the same name both exist; `sendOperation` turns a plugin result with `_file` into `file.path` and drops the base64.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server`; expect the new tests to FAIL.
- [ ] **Step 3:** Implement. `npm run build:shared`.
- [ ] **Step 4:** `npm test -w packages/mcp-server` passes (`tool-surface.test.ts` still sees exactly six tools).
- [ ] **Step 5:** Commit `feat(server): saved recipes and exported files`.

### Task 8: Prelude helpers and long-tail reference

**Files:** Modify `packages/mcp-server/src/prelude/source.ts`; Create `packages/claude-plugin/skills/pluginos-figma/references/new-surfaces.md`; Modify `packages/claude-plugin/skills/pluginos-figma/SKILL.md` (one link line). Tests `packages/mcp-server/src/prelude/__tests__/surfaces.test.ts`.

**Interfaces:** Produces prelude helpers (all throw `Error("PLUGINOS_UNSUPPORTED: <what>")` when the API is missing):
- `PluginOS.motion.stagger(nodes: SceneNode[], styleId: string, stepMs: number): number` (returns count; sets `timelineOffset = i * stepMs / 1000`).
- `PluginOS.motion.styles(): { styleId: string; name: string }[]` (from `figma.motion.figmaAnimationStyles()`).
- `PluginOS.draw.repeat(nodes: SceneNode[], opts: { type?: "linear" | "radial"; count?: number; spacing?: number }): TransformGroupNode`.
- `PluginOS.draw.taper(node: SceneNode, both?: boolean): void`.
- `PluginOS.shader.apply(node: SceneNode, shaderId: string, props?: Record<string, unknown>): Promise<void>` (imports first; effect or fill by the shader's type).
- `references/new-surfaces.md` (≤ 8 KB): Motion, Draw, Shaders, grid, slots and editor APIs as used by PluginOS: the helper signatures above, the runtime gates, and the gotchas from the recon (seconds not ms, import before apply, `setFillsAsync` for patterns, top-level frames only for video export). SKILL.md gains exactly one line pointing to it; `node scripts/check-skill-budget.cjs` stays under 1150 tokens.

- [ ] **Step 1: Failing tests** in `surfaces.test.ts` (run the prelude against a mock `figma` like the existing prelude tests): `PluginOS.motion.stagger` sets offsets 0, 0.08, 0.16 for step 80; without `figma.motion` it throws a message starting `PLUGINOS_UNSUPPORTED`; `PluginOS.draw.repeat` calls `transformGroup` with a `REPEAT` modifier of the given count; `PluginOS.shader.apply` calls `importShaderById` before setting effects.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server`; expect FAIL.
- [ ] **Step 3:** Implement; write the reference file and the SKILL.md line.
- [ ] **Step 4:** `npm test -w packages/mcp-server` and `npm test -w packages/claude-plugin` pass; `node scripts/check-skill-budget.cjs` passes.
- [ ] **Step 5:** Commit `feat(prelude): Motion, Draw and shader helpers with a reference`.

### Task 9: Integration (serial, after Tasks 2–8 are on the branch)

**Files:** `packages/claude-plugin/skills/pluginos-figma/references/operations.md` and `packages/claude-plugin/__tests__/__snapshots__/sync-ops.test.ts.snap` (regenerated), `README.md` (operations heading count, one row per new op, page-scan count, recipes and editors sections), `CHANGELOG.md` (`## Unreleased` bullets: new surfaces, editors, recipes, exported files, typings), `CLAUDE.md` and `.claude/rules/architecture.md` (op count, editors, recipes, `_file`), `.claude/rules/adding-operations.md` (editors field, `unsupported()`, kinds group files, `_file`, `checkpoint: true`), `packages/mcp-server/src/instructions.ts` (one line on recipes and editors if within 2500 chars), `docs/launch/listings.md` op count if present.

- [ ] **Step 1:** `npm run build:shared && npm run sync-ops -w packages/claude-plugin && (cd packages/claude-plugin && npx vitest run -u)`.
- [ ] **Step 2:** Update README/CHANGELOG/CLAUDE.md/rules/instructions; grep every doc for the old op count `35` and `10 page-scan` and fix each to the real numbers (count from `listOperations().length` and `GUARDED_OPS.size`).
- [ ] **Step 3:** `npm run check` exits 0; paste the full output in the report.
- [ ] **Step 4:** Commit `docs: integrate Plan 4 operations, editors and recipes`.
