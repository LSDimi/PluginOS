# Live suite results: 1.0.0-beta.7 (2026-12-14)

Run on the four smoke files. New fixtures sit beside the beta.5 suite, prefixed `Suite b7 · …`; nothing from beta.5 was touched. Every call passed `file`. `reveal` and `reply_comment` with `confirm:true` were not run. `suite_label` drew every result card.

| Editor / file | Where the b7 suite is |
|---|---|
| Design, `PluginOS smoke` | Sections `Suite b7 · Quality` (1400, 12500), `Suite b7 · Tokens, layout, content, collab` (1400, 16000), `Suite b7 · Draw, motion, shaders, recipes` (1400, 19300); export fixtures `Suite b7 · export_motion … (top-level)` at (1400, 21920/22120/22320) |
| FigJam, `Smoke - Figjam` | Section `Suite b7 · FigJam` at (3516, 0), old suite at x 0..3116 |
| Slides, `Smoke - Slides` | 13 new slides `Suite b7 · …` at the end of the row (slides 1.15 to 1.27) |
| Buzz, `Smoke - Buzz` | 12 new assets `Suite b7 · …` at the end of Row 1, plus 3 `Suite b7 · buzz_bulk_fill · n` copies |

## Totals

| Group | Pass | Note | Fail |
|---|---|---|---|
| Quality (lint, accessibility, components, cleanup, colors, typography, new cells) | 21 | 1 | 3 |
| Tokens, layout, content, export, annotations, collab | 18 | 5 | 0 |
| Draw, motion, shaders, recipes | 16 | 4 | 0 |
| FigJam | 10 | 3 | 0 |
| Slides | 8 | 4 | 0 |
| Buzz | 9 | 3 | 0 |
| Total | 82 | 20 | 3 |

Convention used for fixtures: fixtures sit in a non-filled `fixture` frame inside each cell, and scan ops get the fixture frame id (not child ids) to check that `node_ids` now descends.

## Design: Quality

| Op | Status | Key numbers | Notes |
|---|---|---|---|
| lint_styles | pass | 4 nodes scanned, 3 issues, 2 ms | Frame id: descends. Style-bound rect clean. |
| lint_detached | pass | count 1, 1 ms | `source: detachedInfo`, `detachedFrom` = main component. Instance renamed `Card instance`, detached copy `Card detached` still found. |
| lint_naming | pass | 3 (Frame 1, Group 3, Rectangle 2), 1 ms | `Header` clean. |
| validate_ds_compliance | pass | 6 nodes, 14 findings: P0 1 (1.61), P1 6, P2 6 (1 detached + 5 spacing), P3 1, 2 ms | Detached now reported (beta.5: 0). |
| overview | pass | 1 page, 92 top-level, 43 frames, 10 components, 2 variable collections, paint 2, effect 1, 2 ms | |
| check_contrast | pass | 1.92 fail, 21 pass, 4.54 pass; 1 ms | |
| check_touch_targets | pass | 3 violations, 1 ms | |
| find_instances | pass | 3, 7 ms | Used name `Chip b7` so the beta.5 `Chip` suite does not add 3 more. |
| analyze_overrides | fail | 3 instances; `overrideCount` 1 with `["name"]` on renamed plain instances; text+fill override: `overrideCount` 2 but 6 fields `fills, height, name, width, characters, styledTextSegments` | Issue 7 is not fixed: rename still counts as an override; count and field list still disagree; `height`/`width` appear because the text change resized the auto-layout instance. |
| create_frame (`parent_id`) | pass | frame created inside the fixture at 20,20, 7 ms | Lands in the parent, not the page root. |
| clone_node | pass | clone `Source clone` in the source's parent, after Source, 5 ms | |
| clone_node (`parent_id`) | pass | clone lands inside `Target` frame at 20,20, source unchanged, 4 ms | New cell. |
| audit_slots | pass | 6 nodes, 2 slots (component slot 0 children, instance slot 1 child), 0 violations, 1 ms | Passing a frame id now finds the slots. |
| fill_slot | pass | `{slot:"Body", added:1}`, 15 ms | Instance slot holds the clone; source kept. |
| rename_layers | note | frame id: `renamed 0`; child ids: `renamed 2` | `node_ids` is not expanded to children for this op. |
| remove_hidden | fail | frame id with 2 hidden children: `count 0`; child ids: dry 2, then `removed:true` | Does not descend, unlike the scan ops. |
| round_values | fail | frame id with fractional children: `count 0`; child ids: dry 8, then "Rounded 8 values" | Same: no descent. |
| delete_node | pass | deleted 2, not_found 0, 3 ms | |
| set_fills | pass | updated 2, failed 0, 6 ms | Read back #EF4444 at opacity 0.8. |
| extract_palette | pass | 3 unique, counts 3/2/1, 0 ms | Summary says "across 7 nodes" for 6 swatches (fixture frame probably counted). |
| find_non_style_colors | pass | 2, 1 ms | |
| audit_text_styles | pass | 5 nodes, 4 unique, 1 ms | |
| list_fonts | pass | Inter 3 (Regular + Bold, mixed text counted in both), Georgia 1, 2 ms | No `mixed` family any more. |
| list_operations (category all) | pass | 63 of 63 ops, compact form, no cut-off | Includes recipes. |
| list_operations (`file` arg) | pass | Figjam -> `editor:figjam`, 16 ops, 7 categories; Slides -> `slides`, 16 (adds `audit_deck`); Buzz -> `buzz`, 16 (adds `buzz_bulk_fill`) | The `file` arg selects the editor's list from any target. |

## Design: Tokens, layout, content, export, annotations, collab

| Op | Status | Key numbers | Notes |
|---|---|---|---|
| list_variables | pass | 3 collections, 10 variables, 1 ms | `Suite b7 vars` Light/Dark, 4 vars. |
| export_tokens | pass | Light bg #ffffff fg #1a1a1f 16 / 8; Dark bg #1a1a1f fg #f2f2f2 24 / 12, 2 ms | |
| audit_theme_overrides | note | `collections: []` + Enterprise hint, 1 ms | Non-empty path needs Enterprise. |
| library_variable_coverage | pass | bound_local 5, bound_library 0, unbound 3, 1 ms | Unbound 3 = raw fill, raw radius, plus a raw stroke I gave the bound rect. |
| audit_spacing | pass | 3 violations (itemSpacing 5, paddingLeft 13, paddingRight 13), unique 0,5,8,13,16, 1 ms | |
| move_node | pass | moved 1: 20,60 to 200,150, 2 ms | Read back. |
| resize_node | pass | 60x60 to 200x120, 1 ms | Read back. |
| audit_grid_layouts | pass | 11 nodes, 1 grid (2x2 gap 8/8), 1 candidate (2x2), 0 ms | |
| convert_to_grid | pass | `{rows:2, columns:3}`, 3 ms | Read back GRID. |
| audit_slots | pass | `[component, instance]` 2 slots; `[instance]` 1 slot; `[fixture frame]` 2 slots; 0 violations, 1-2 ms | The beta.5 fail is fixed. |
| fill_slot | pass | `{slot:"content", added:1}`, 8 ms | Source kept. |
| set_text | pass | updated 1, failed 0, 2 ms | Read back. |
| populate_text | note | frame id: `populated 0`; text ids: `populated 2` (15 ms), `keep-me` untouched | No descent for `node_ids`. |
| extract_css | pass | 1 node (frame only), 240px wide, height 49px, radius 12, bg #f2f7ff, flex column gap 8, 1 ms | Child text not listed. |
| screenshot | pass | 200x120 PNG, 2739 bytes, 5 ms | Image matched the fixture. |
| export_annotations | pass | total 2; pinned [width, fills] and []; markdown present, 3 ms | |
| generate_spacing_specs | pass | padding 12/20/12/20, item_spacing 12, 2 gaps of 12 px, measurements 0, 1 ms | |
| list_comments | note | `file_key required on first use in this file.` | Same as beta.5. |
| reply_comment | note | same error, preview only, never `confirm:true` | |
| reveal | note | not run by design | |
| checkpoint | pass | saved, 1489 ms | |
| journal | pass | 5 entries newest first (`populate_text /47` first), none reverted, 3 ms | |
| revert | pass | `restored:1, skipped:[], manual:[]`, 2 ms | Name read back as `revert-original`. |

## Design: Draw, motion, shaders, recipes

| Op | Status | Key numbers | Notes |
|---|---|---|---|
| audit_strokes | pass | 4 nodes, basic 2, dynamic 1, stretch 0, scatter 0, variable_width 1, 0 ms | |
| audit_effects | pass | LAYER_BLUR 1, DROP_SHADOW 1, heavy 0, unstyled 2, 1 ms | |
| apply_stroke_style | pass | TAPER, MIRRORED_TAPER, BRUSH STRETCH `HEIST`, 1-3 ms | Read back. |
| normalize_effects | note | frame id: 0 groups; child ids: dry 1 group, `dry_run:false` bound 2 to `Suite b7/1`, 14 ms | No descent for `node_ids`. fx3 (radius 20) untouched. |
| create_repeat | pass | TRANSFORM_GROUP, REPEAT LINEAR HORIZONTAL count 5 offset 20, 3 ms | |
| apply_pattern | pass | updated 1, skipped 0, fill PATTERN HORIZONTAL_HEXAGONAL, 2 ms | |
| create_text_path | pass | TEXT_PATH with the text, parent stays the fixture, 5 ms | |
| audit_motion | pass | animated 2 of 4 nodes (OPACITY keyframes 2000 ms LINEAR; rotation style 900 ms EASE_OUT), unbound easing 2, 2 ms | |
| lint_motion | pass | 4 issues: duration_over_max, easing_not_bound x2, linear_easing, 2 ms | |
| apply_animation_style | pass | opacity 800 +100, position 1200 (+ rotation 900, opacity 2500 for lint fixtures), 2-13 ms | |
| create_stagger | pass | updated 4, step_ms 150, styleId Scale, 5 ms | |
| set_keyframes | pass | TRANSLATION_X 3 kf; also OPACITY 2, ROTATION 2, ball 2, 1-12 ms | |
| export_motion | note | styled frame: GIF 28144 B (2115 ms), MP4 14204 B (2592 ms); static frame: `not_animated`; frame inside section: `not_top_level`; child-only animation: GIF 27358 B exported (2416 ms) | Child-only animation was expected to return `not_animated`; it exports. Files in `~/.pluginos/v1/exports/`. |
| list_shaders | note | `{shaders:[], total:0}` | No shader reachable. |
| apply_shader | note | `shader_id:"bogus"` -> `shader_not_found` | Real apply untestable. |
| audit_shader_usage | pass | 3 nodes, 0 uses | |
| save_recipe | pass | `{saved:"suite_b7_probe", kind:"read", bytes:124}`; run returned children 3 | |
| list_recipes | pass | total 2 before delete, total 1 after | |
| delete_recipe | pass | `{deleted:"suite_b7_probe"}` | `suite_label` untouched. |
| save_recipe (built-in name) | pass | `name_taken`, `"lint_styles" is a built-in operation.` | |

## FigJam (`Smoke - Figjam`, section `Suite b7 · FigJam`)

| Op | Status | Key numbers | Notes |
|---|---|---|---|
| rename_layers | pass | renamed 3, 5 ms | |
| set_text | pass | updated 1, 4 ms | Journal row `nodes:0` (sticky text not journaled). |
| delete_node | pass | deleted 1, 3 ms | |
| list_comments | note | `file_key required on first use in this file.` | |
| reply_comment | note | same error | |
| reveal | note | not run | |
| checkpoint | pass | 687 ms | |
| revert | pass | `restored:1, skipped:[], manual:[]`, 2 ms | |
| journal | pass | 7 entries, newest first, 1 ms | First `execute_figma` row is `partial:true` (the timed-out build call). |
| screenshot | pass | 820x560, 12614 bytes, 37 ms | |
| overview | pass | `editor_type:figjam`, top_level 2, 0 ms | |
| board_to_table | pass | `tableId:"12:297", rows:4`, 28 ms | Table lands inside the stickies' section; section grew 820x560 to 1236x560; stickies kept. TABLE is 5x3. |
| lint_styles (refused) | pass | `unsupported_editor`, `lint_styles works in: figma.` | |

## Slides (`Smoke - Slides`)

| Op | Status | Key numbers | Notes |
|---|---|---|---|
| rename_layers | pass | renamed 3, 13 ms | |
| set_text | pass | updated 1, 3 ms | Journal `nodes:1`. |
| delete_node | note | deleted 1, not_found 0, 5 ms | The refusal call (`node_ids:["1:46","0:3"]`, slide row + grid) was not run: denied by the session's permission classifier (see below). |
| list_comments | note | `file_key required on first use in this file.` | |
| reply_comment | note | same error | |
| reveal | note | not run | |
| checkpoint | pass | 665 ms | |
| revert | pass | `restored:1`, 3 ms | |
| journal | pass | 5 entries, 1 ms | |
| screenshot | pass | 1920x1080, 4493 bytes, 33 ms | |
| overview | pass | `editor_type:slides`, "Light slides" 23 vars, 8 text styles, 4 ms | |
| audit_deck | pass | 27 slides, 21 issues, 4 ms | Fixture slide: small_text x2 (10 px, 8 px) + no_title; empty slide: empty_slide. Other b7 slides were still empty at audit time and are flagged `empty_slide`. |

## Buzz (`Smoke - Buzz`)

| Op | Status | Key numbers | Notes |
|---|---|---|---|
| rename_layers | pass | renamed 3, 13 ms | |
| set_text | pass | updated 1, 7 ms | |
| delete_node | pass | deleted 1, 6 ms | |
| list_comments | note | `file_key required on first use in this file.` | |
| reply_comment | note | same error | |
| reveal | note | not run | |
| checkpoint | pass | 683 ms | |
| revert | pass | `restored:1`, 3 ms | |
| journal | pass | 4 entries, 1 ms | |
| screenshot | pass | 1080x1080, 7658 bytes, 51 ms | |
| overview | pass | `editor_type:buzz`, 1 ms | |
| buzz_bulk_fill | pass | created 3 (`15:102`, `15:105`, `15:108`), skipped_fields [], 13 ms | Copies named `Suite b7 · buzz_bulk_fill · 1/2/3`; texts filled; template unchanged. |

## Fails and surprises

1. **analyze_overrides (fail, issue 7 still present).** Renamed plain instances: `overrideCount: 1, overriddenFields: ["name"]`. Text+fill override: `overrideCount: 2` with `overriddenFields: ["fills","height","name","width","characters","styledTextSegments"]`.
2. **remove_hidden and round_values do not descend (fail).** `node_ids:[frame]` returns `{"hidden":[],"count":0,"removed":false,...}` and `{"fractional":[],"count":0,...}` while the frame holds 2 hidden and 8 fractional values; passing the child ids works. The same is true (note) for `rename_layers` (`renamed:0`), `populate_text` (`populated:0`) and `normalize_effects` (`total_groups:0`). Scan/lint/audit ops (lint_*, check_*, audit_*, validate_ds_compliance, find_non_style_colors, extract_palette, list_fonts, library_variable_coverage) all descend correctly.
3. **`suite_label` clips its details text.** Cards are created at height 40 with `primaryAxisSizingMode` FIXED because `card.resize(w, 40)` runs after `primaryAxisSizingMode = 'AUTO'` (it flips back to FIXED). In every card the details were cut off until I set `primaryAxisSizingMode = 'AUTO'` on all 68 Design cards (and the FigJam, Slides, Buzz cards) after the run. The recipe on disk (`~/.pluginos/v1/recipes/suite_label.js`) is unchanged since beta.5 apart from the append-before-FILL order. The recipe now works in all four editors (FigJam included).
4. **export_motion on child-only animation exports instead of `not_animated`.** Frame with only a child `TRANSLATION_X` keyframe track: GIF 27358 B succeeded. A truly static frame returns `{"error":"not_animated"}`. Frame inside a section: `{"error":"not_top_level"}`.
5. **Slides `delete_node` refusal row not run.** The call with the slide row and grid ids was denied before reaching the plugin: "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Destructive or Unwanted Actions]." Not retried. The refusal itself stays unverified in beta.7 (beta.5: `refused:["1:46","0:3"]`).
6. **FigJam build timed out once.** A 22-sticky `execute_figma` build hit the 30000 ms limit ("Execution timed out after 30000 ms … journal_entry …/1, partial"); 21 nodes were created before it stopped, one stray sticky at the page root (`12:277`) was moved into its cell by hand. The same kind of call then ran in 42 ms. Likely the file being in the background; not isolated.
7. **`list_comments` / `reply_comment`**: `{"error":"file_key required on first use in this file.","_hint":"Pass the file's URL or key once; it is then remembered in the file."}` in all four files, unchanged from beta.5. `get_status` shows `rest: configured`.
8. `board_to_table` grows the stickies' section, which made the cell 1236 wide and overlap its neighbour; I widened the parent section to fit.
9. `extract_palette` summary counts one node more than the swatches ("across 7 nodes" for 6 swatches). Cosmetic.
10. `list_operations` with `file` for a FigJam file and no category returns the category list (16 ops), not the old "12 ops" in `live-suite.md`; Slides and Buzz also list 16.
11. Pre-existing: about 30 loose `result: …` frames (beta.5 failed `suite_label` runs) still sit at the page root (0,0) in `PluginOS smoke`. Not touched.
12. I created one duplicate empty cell frame by mistake in the Draw section and removed it (my own node, id `51:1488`).
