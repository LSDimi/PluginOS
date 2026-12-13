File: PluginOS smoke (Figma Design) | Section: `Suite · Draw, motion, shaders, recipes` (x=1400, y=10000, page "Page 1") | 2026-12-13

All calls passed `file: "PluginOS smoke"`. Fixtures are built in `execute_figma` inside the cell frame named after the op. Result cards were created through `execute_figma` replicating the `suite_label` look, because the recipe itself fails (see Issues).

| op | fixture | call (params) | expected | actual | status | ms |
|---|---|---|---|---|---|---|
| audit_strokes | 3 rects, 6 px stroke: plain; `variableWidthStrokeProperties={widthProfile:"TAPER"}`; `complexStrokeProperties={type:"DYNAMIC",frequency:1,wiggle:1,smoothen:.5}` | `node_ids:[3 ids]` | 2 basic, 1 dynamic, 1 variable width | counts basic 2, dynamic 1, stretch 0, scatter 0, variable_width 1 (taper rect typed "basic", variable_width true) | pass | 2 |
| audit_effects | 3 rects: LAYER_BLUR r8; DROP_SHADOW; none | `node_ids:[3 ids]` | 2 effect types, 2 unstyled, 0 heavy | counts_by_type LAYER_BLUR 1, DROP_SHADOW 1; heavy []; unstyled_count 2 | pass | 2 |
| apply_stroke_style | 3 rects with 6 px stroke | `{node_ids:[a],preset:"taper"}`, `{[b],"taper_both"}`, `{[c],"brush_stretch"}` | TAPER, MIRRORED_TAPER, STRETCH brush | read back TAPER, MIRRORED_TAPER, `{type:BRUSH,brushType:STRETCH,brushName:HEIST,direction:FORWARD}`; response brush "HEIST" | pass | 4, 5, 5 |
| normalize_effects | 3 rects: fx1, fx2 identical DROP_SHADOW; fx3 same shadow with radius 20 | `{node_ids:[3],dry_run:false,name_prefix:"Suite/"}` | 1 group of 2 bound to a new style | total_groups 1, bound 2, style `new:Suite/1`; fx1 `effectStyleId` set; fx3 untouched | pass | 22 |
| create_repeat | 1 rect 40x40 | `{node_ids:[rect],type:"linear",count:5,spacing:20}` | TRANSFORM_GROUP with REPEAT | groupId 36:402; `transformModifiers` REPEAT LINEAR HORIZONTAL count 5 offset 20 | pass | 5 |
| apply_pattern | ellipse 20x20 (tile) + rect 200x150 (target) | `{node_ids:[target],source_node_id:tile,tile:"hex_h",spacing:4}` | PATTERN fill | updated 1, skipped 0; fill PATTERN HORIZONTAL_HEXAGONAL | pass | 3 |
| create_text_path | vector (`M 0 80 C 60 0 140 0 200 80`) in cell frame | `{node_id,text:"PluginOS text on a path",font_size:20}` | TEXT_PATH with the text, source removed | nodeId 36:427, TEXT_PATH, characters correct; parent already the cell frame (not PAGE) | pass | 27 |
| audit_motion | 3 rects: OPACITY keyframes 0->1 over 2000 ms LINEAR (a1); style rotation 900 ms (a2); static (a3) | `node_ids:[3]` | 2 animated | animated 2: a1 tracks 1 duration 2000 LINEAR; a2 styles 1 duration 900 EASE_OUT; unbound_easing 2; static ignored | pass | 3 |
| lint_motion | 2 rects: opacity style 2500 ms; ROTATION keyframes LINEAR | `node_ids:[2]` | duration, easing_not_bound, linear_easing | 4 issues: duration_over_max (2500 vs 1000), easing_not_bound x2, linear_easing | pass | 2 |
| apply_animation_style | 2 rects | `{[s1],style:"opacity",duration_ms:800,delay_ms:100}`, `{[s2],style:"position",duration_ms:1200}` | styles applied | updated 1, styleId "Opacity" / "Position" | pass | 19, 6 |
| create_stagger | 4 rects in a row | `{node_ids:[4],style:"scale",step_ms:150,duration_ms:600}` | 4 updated | updated 4, step_ms 150, styleId "Scale" | pass | 7 |
| set_keyframes | 1 rect 100x100 | `{node_id,field:"TRANSLATION_X",keyframes:"[{t:0,value:0},{t:500,value:120},{t:1000,value:0}]",easing:"EASE_IN_AND_OUT"}` | 3 keyframes | keyframes 3 (also used: ball TRANSLATION_X 2 kf, a1 OPACITY 2 kf, l2 ROTATION 2 kf) | pass | 4 (2-4) |
| export_motion | top-level frame 160x100 (on the page, below the section at y=12460) with child "ball" TRANSLATION_X keyframes and an opacity style on the frame | `{node_id,format:"gif",fps:15,max_size:320}`; `{format:"mp4",fps:24,max_size:320}` | files saved | GIF 28035 B `~/.pluginos/v1/exports/20261213-034900-Suite _ export_motion fixture _top-level_.gif` image/gif; MP4 6699 B `.../20261213-034905-Suite _ export_motion fixture _top-level_.mp4` video/mp4; `ls -l` confirms both sizes | pass | 2072, 2082 |
| list_shaders | none | `{}` | list or documented unsupported | `{shaders:[],total:0}` | note (empty list, so no real shader to apply) | 0 |
| apply_shader | rect 150x150 | `{node_ids:[rect],shader_id:"bogus"}` | refusal | `{error:"shader_not_found", shader_id:"bogus"}`; real apply not testable | note | 2 |
| audit_shader_usage | 2 plain rects | `node_ids:[2]` | 0 uses | shaders [], total_uses 0 | pass | 0 |
| save_recipe | frame "probe_target" with 3 rects (39:603) | `{name:"suite_probe",kind:"read",code:"const n=await figma.getNodeByIdAsync(params.node_id);return {id:params.node_id,children:n&&n.children?n.children.length:-1};",params_schema:"{ node_id: string }"}` | saved | `{saved:"suite_probe",kind:"read",bytes:138}`; run_operation `suite_probe {node_id:"39:603"}` -> `{id:"39:603",children:3}` | pass | n/a |
| list_recipes | none | `{}` before and after delete | suite_label, suite_probe, then only suite_label | total 2 (both listed), then total 1 | pass | n/a |
| delete_recipe | none | `{name:"suite_probe"}` | gone | `{deleted:"suite_probe"}`; list shows only suite_label | pass | n/a |
| save_recipe (built-in name) | none | `{name:"lint_styles",description,kind:"read",code:"return 1;"}` | rejected | `{error:"name_taken", reason:"\"lint_styles\" is a built-in operation."}` | pass | n/a |

suite_label itself was not overwritten or deleted.

## Issues found

1. `suite_label` recipe is broken: every call fails with `Execution failed: in set_layoutSizingHorizontal: node must be an auto-layout frame or a child of an auto-layout frame`. Cause in `~/.pluginos/v1/recipes/suite_label.js`: `d.layoutSizingHorizontal = 'FILL'` is set on the details text before `card.appendChild(d)`. Fix: append first, then set FILL. No node is left behind. Reproduced with minimal params (`title`, `status`, `details`, `parent_id`). Workaround used here: `execute_figma` creating the same card (append first, then FILL). Other agents likely hit this too.
2. `export_motion` requires a direct child of the page: a frame inside a Section returns `not_top_level` ("a direct child of the page"). The fixture had to leave the cell and live below the section (`Suite · export_motion fixture (top-level)`, 36:448).
3. `export_motion` on a top-level frame whose only animation is a child keyframe track (ball TRANSLATION_X) fails: `export_failed / Video export failed` (GIF and MP4, ~2 s each). After applying an animation style to the frame itself (`apply_animation_style opacity 1000 ms`), both exports succeed. The op's `not_animated` guard does not catch this case.
4. `list_shaders` returned `[]` in 0 ms (no hang); real shader apply is untested because no shader id is reachable.
5. `apply_stroke_style` brush_stretch and `create_text_path` worked first try: no `loadBrushesAsync` needed by the caller, and `create_text_path` left the TEXT_PATH inside the original parent frame (the live-facts note said the page; the op now handles it).
6. `audit_strokes` types a TAPER stroke as `type:"basic"` with `variable_width:true` (consistent with its description, noted for clarity).
