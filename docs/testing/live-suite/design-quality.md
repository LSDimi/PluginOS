File: PluginOS smoke (Figma Design) | Section: `Suite · Quality` (x=1400, y=0) | 2026-12-13

Conventions: every call passes `file: "PluginOS smoke"`. Fixtures are scoped with `node_ids`. In this build `node_ids` acts on exactly the listed nodes and does not descend into children, so the fixture's child ids are passed. Each cell is a 360x400 auto-layout frame with the fixture children `layoutPositioning: ABSOLUTE`, so the result card sits at the bottom. Local paint style `Suite/Brand Primary` is used for "bound" fixtures.

| op | fixture | call (params) | expected | actual | status | ms |
|---|---|---|---|---|---|---|
| lint_styles | rect #3B82F6 (raw), rect bound to local style, text raw fill + no text style | `node_ids:[3 children]` | 3 issues, bound rect not flagged | 3 issues (raw fill rect; raw fill + no text style on text); bound rect clean | pass | 2 |
| lint_detached | component `Card`, instance renamed `Card`, detached frame `Card` (via detachInstance) | `node_ids:[comp, inst, det]` | 1 detached | count 1 (the detached frame) | pass | 0 |
| lint_naming | frames `Frame 1`, `Group 3`, rect `Rectangle 2`, frame `Header` | `node_ids:[4 ids]` | 3 | 3, `Header` not flagged | pass | 0 |
| validate_ds_compliance | auto-layout frame pad 13 gap 7, text #CCCCCC on white, raw rect `Rectangle 9`, component `Tag` + detached `Tag` | `node_ids:[root + 4 children]` | contrast P0, style P1, spacing P2, naming P3 | 13 findings: P0 1 (1.61), P1 6, P2 5 spacing, P3 1; detached 0 (see issues) | pass | 2 |
| overview | none (file-wide) | `{}` | pages/variables/styles map | 1 page, 2 collections, 1 paint style | pass | 5 |
| check_contrast | white frame, texts #BBBBBB, #000000, #767676 | `node_ids:[3 texts]` | 1 fail, 2 pass | ratios 1.92 (fail), 21, 4.54; 2 pass, 1 fail | pass | 1 |
| check_touch_targets | frames `Button` 24x24, `Button Large` 48x48, `Link` 30x16, `Input small` 100x30 | `node_ids:[4 ids]` | 3 violations | 3 (Button, Link, Input small) | pass | 0 |
| find_instances | component `Chip` + 3 instances | `name:"Chip"` | 3 | 3 | pass | 7 |
| analyze_overrides | component `Pill`; instance renamed only; instance with text + fill override | `node_ids:[2 instances]` | 1 plain, 1 overridden | both reported with overrides; plain one counts `name` as an override; overridden has overrideCount 2 but 4 fields | note | 1 |
| create_frame | none | `name:"Created by op", width:160, height:100, x:1880, y:800, auto_layout:VERTICAL, padding:16, item_spacing:8, fills:"#C7D2FE"` | frame created | created 39:852; lands on page root, moved into cell by hand | note | 16 |
| clone_node | rect `Source` | `node_id, x:160, y:50, new_name:"Source clone"` | clone beside source | first call "Plugin disconnected", retry OK; clone parented to Page 1 not the cell; moved by hand | note | 11 |
| audit_slots | component with empty slot `Content` (comp.createSlot) | `node_ids:[comp, slot]`; later the filled instance slot | 1 slot, 0 children; then 1 child | slots 1 children 0; after fill_slot children 1; 0 violations | pass | 0 |
| fill_slot | component `SlotHost` with slot `Body`, its instance, source rect | `instance_id, slot_name:"Body", source_node_ids:[rect]` | 1 added, source stays | `{slot:"Body", added:1}` | pass | 13 |
| rename_layers | `before` + `after` frames, each `Frame 11`, `Frame 12`, `Keep me` | `node_ids:[Frame 11, Frame 12], find:"Frame", replace:"Card"` | 2 renamed | renamed 2 (`Card 11`, `Card 12`); before copy unchanged | pass | 4 |
| remove_hidden | frame with 2 hidden rects + 1 visible; `before` copy | `node_ids:[3 rects]` then `dry_run:false` | dry: 2, removed false; real: removed | dry 2 / removed false; real removed true, visible rect kept | pass | 1 / 6 |
| round_values | `before` + `after` frames: rect 10.4,10.6,50.3x30.7; rect 20.5,70.25,40.75x40.5; whole rect | `node_ids:[3 rects]` dry then `dry_run:false` | 8 fractional values rounded | dry 8, then "Rounded 8 values"; verified on canvas | pass | 1 / 5 |
| delete_node | 3 rects (2 red, 1 green) | `node_ids:[2 red]` | 2 deleted | deleted 2, not_found 0, green stays | pass | 5 |
| set_fills | `before` + `after` frames, 3 rects | `node_ids:[Rect 1, Rect 2], color:"#EF4444", opacity:0.8` | 2 updated | updated 2, failed 0; Rect 3 untouched; canvas confirms | pass | 6 |
| extract_palette | 6 swatches: #EF4444 x2, #3B82F6 x1, #10B981 x3 | `node_ids:[6 swatches]` | 3 unique | 3 unique, counts 3/2/1 | pass | 1 |
| find_non_style_colors | 2 raw rects + 1 style-bound rect | `node_ids:[3 rects]` | 2 | 2 (#ef4444, #10b981) | pass | 1 |
| audit_text_styles | texts Inter 12R, Inter 16R x2, Inter 16 Bold, Roboto 20R | `node_ids:[5 texts]` | 4 unique | 5 nodes, 4 unique, counts correct | pass | 2 |
| list_fonts | Inter Regular, Inter Bold, Georgia, one text mixing Regular + Bold | `node_ids:[4 texts]` | Inter x3 (counting mixed), Georgia x1 | Inter 2, Georgia 1, `mixed` 1 | note | 1 |

Counts: 18 pass, 0 fail, 4 note (analyze_overrides, create_frame, clone_node, list_fonts).

## Issues found

- `node_ids` does not descend into children (lint_styles, check_contrast, validate_ds_compliance, remove_hidden). Passing a frame id returned `total_checked: 0`, 0 hidden, `total_nodes: 1`. Unclear whether intended; a doc line would help.
- `lint_detached` matches a FRAME against INSTANCE layer names, not the main component name. A detached copy of an instance renamed `Card instance` was missed: `{"detached":[],"count":0}`. Found after renaming the instance to `Card`. `validate_ds_compliance` reported `detached: 0` for its fixture for the same reason.
- `clone_node` parents the clone to Page 1 (page root), not the source's parent; no parent param. `create_frame` also always lands on the page root.
- `clone_node` first call returned `Error: Plugin disconnected` while an execute_figma call ran in parallel; one retry succeeded.
- `analyze_overrides` counts a layer rename as an override (`overriddenFields: ["name"]` on an otherwise plain instance), and `overrideCount: 2` lists 4 fields (`fills, name, characters, styledTextSegments`).
- `list_fonts` reports a mixed-font text as family `"mixed"`, `styles: []`; its Inter styles are not counted under Inter.
- `suite_label` first failed with `in set_layoutSizingHorizontal: node must be an auto-layout frame or a child of an auto-layout frame` (recipe bug, fixed by the controller mid-run; 5 calls errored, no strays left in my section). Cells were converted to auto-layout (children ABSOLUTE) while diagnosing; kept.
- Slots: `figma.createSlot` does not exist; only `component.createSlot()`. Fixtures use that.
- No op was run with `scope: "page"`; all reads used `node_ids`. `find_instances` is page-wide by design and returned only the 3 `Chip` instances.
