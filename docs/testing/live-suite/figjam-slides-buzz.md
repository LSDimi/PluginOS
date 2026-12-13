# Live suite: FigJam, Slides, Buzz (2026-12-13)

Common: all calls pass `file: "<file name>"`. Journal ids are `7f0d7188-7279-4368-9125-69066f2488cf/<n>` (counter restarts per file). `list_comments` / `reply_comment` need `file_key`; the synthetic file ids from `list_files` are not real Figma keys, so those two are `note` (PAT lookup fails: "File not found, or the PAT's account lacks access to it"; PAT presence unconfirmed). `reveal` is not run by design. Fixtures for rename/set_text/delete/revert: texts (Slides, Buzz) or stickies (FigJam) named `old_a/b/c`, `headline`/`before`, `keep me` + `delete me`, `revert target`.

## FigJam: "Smoke - Figjam", section "Suite · FigJam" (3:2, 0,0). Cells are nested sections (560x560).

| op | fixture | call | expected | actual | status | ms |
|---|---|---|---|---|---|---|
| rename_layers | 3 stickies `old_a/b/c` (3:16,3:20,3:24) in cell 3:3 | `{node_ids:[3:16,3:20,3:24], find:"old_", replace:"item_"}` | renamed 3 | `renamed:3` | pass | 12 |
| set_text | sticky "before" 3:28 in 3:4 | `{node_ids:[3:28], text:"after text"}` | updated 1 | `updated:1, failed:0`; journal row `nodes:0` (sticky text not journaled, by design) | pass | 3 |
| delete_node | stickies `keep me` 3:32, `delete me` 3:36 in 3:5 | `{node_ids:[3:36]}` | deleted 1 | `deleted:1, not_found:0`; 3:36 gone | pass | 4 |
| list_comments | none | `{}`, then `{file_key:"syn_8nzrr5is"}` | comments or PAT message | first: `file_key required on first use`; second: `File not found, or the PAT's account lacks access to it` | note | 1030 |
| reply_comment | none | `{comment_id:"0", message:"suite preview only"}` (+ file_key retry), no confirm | preview | same two errors; never `confirm:true` | note | 797 |
| reveal | none | not run | n/a | card only | note | - |
| checkpoint | none | `{}` | checkpoint name | `checkpoint:"PluginOS · Cowork (Steve) · checkpoint"` | pass | 1097 |
| revert | sticky "revert target" 3:40 in 3:10 | `rename_layers {node_ids:[3:40], find:"revert target", replace:"RENAMED"}` -> entry `.../7`; `revert {entry:".../7"}` | restored 1 | `restored:1, skipped:[], manual:[], reverted:[.../7]`; name back to `revert target` | pass | 2 |
| journal | none | `{limit:10}` | entries newest first | 6 entries, shapes as documented; `set_text` row `nodes:0` | pass | 1 |
| screenshot | cell 3:3 | `{node_id:"3:3"}` (`node_ids` rejected: `no_target`) | png + dims | `width:360 height:360 bytes:9780` | pass | 56 |
| overview | none | `{}` | editor summary | `editor_type:figjam`, 1 page, 0 variables/styles | pass | 2 |
| board_to_table | 4 stickies Name/Ada/Role/Eng.. (3:44,3:48,3:52,3:56) in 3:14 | `{node_ids:[3:44,3:48,3:52,3:56]}` | table created, stickies kept | `tableId:"3:60", rows:4`; table created at page top level (1770,860), I moved it into the section (row 4); stickies kept | pass | 49 |
| lint_styles (refused) | none | `{node_ids:["3:16"]}` | unsupported_editor | `{error:"unsupported_editor", op:"lint_styles", editor:"figjam", _hint:"lint_styles works in: figma."}` | pass | 0 |

Cards: built with execute_figma shapes (suite_label failed at the time, see issues).

## Slides: "Smoke - Slides", new slides "Suite · <op>" appended to row 1:46 (3:2 .. 3:14). Slide "1" untouched.

| op | fixture | call | expected | actual | status | ms |
|---|---|---|---|---|---|---|
| rename_layers | slide 3:2, texts `old_a/b/c` (3:15..3:17) | `{node_ids:[3:15,3:16,3:17], find:"old_", replace:"item_"}` | renamed 3 | `renamed:3` | pass | 8 |
| set_text | slide 3:3, text 3:18 "before" | `{node_ids:[3:18], text:"after"}` | updated 1 | `updated:1, failed:0`; journal `nodes:1` | pass | 6 |
| delete_node | slide 3:4, `keep me` 3:19, `delete me` 3:20 | `{node_ids:[3:20]}`; refusal: `{node_ids:["1:46","0:3"]}` (row, grid) | deleted 1; grid/row refused | `deleted:1`; second: `deleted:0, refused:["1:46","0:3"]`, "does not delete pages, the document or a Slides/Buzz grid or row" | pass | 7 / 1 |
| list_comments | none | `{}` | PAT message | `file_key required on first use in this file` | note | 1 |
| reply_comment | none | `{comment_id:"0", message:"suite preview only"}` | preview | `file_key required on first use` | note | 1 |
| reveal | none | not run | n/a | card only | note | - |
| checkpoint | none | `{}` | checkpoint name | `PluginOS · Cowork (Steve) · checkpoint` | pass | 701 |
| revert | slide 3:9, text 3:21 "revert target" | rename -> `.../5`; `revert {entry:".../5"}` | restored 1 | `restored:1, skipped:[], manual:[]` | pass | 1 |
| journal | none | `{limit:10}` | entries | 5 entries newest first | pass | 0 |
| screenshot | slide 3:2 | `{node_id:"3:2"}` | png + dims | `width:1920 height:1080 bytes:4900` | pass | 52 |
| overview | none | `{}` | editor summary | `editor_type:slides`, 1 page, variable collection "Light slides" (23), text styles 8 | pass | 9 |
| audit_deck | slide 3:13: two texts 10px/8px, no title; slide 3:14 "Suite · empty" (kept empty) | `{}` (whole deck) | small_text, no_title, empty_slide | `slides:14, total_issues:11`: 3:13 small_text x2 + no_title; 3:14 empty_slide; 7 other test slides flagged empty_slide (they had no content at audit time) | pass | 1 |

Cards: execute_figma (rectangle + text, x=900,y=60). The "Suite · empty" slide has no card so it stays empty; its result is on slide 3:13's card.

## Buzz: "Smoke - Buzz", new FRAME assets appended to row "Row 1" (1:3). Asset "Untitled" (1:2) untouched. The row wraps after 12 assets (13th at y=1320).

| op | fixture | call | expected | actual | status | ms |
|---|---|---|---|---|---|---|
| rename_layers | asset 5:2, texts `old_a/b/c` (5:14..5:16) | `{node_ids:[5:14,5:15,5:16], find:"old_", replace:"item_"}` | renamed 3 | `renamed:3` | pass | 3 |
| set_text | asset 5:3, text 5:17 | `{node_ids:[5:17], text:"after"}` | updated 1 | `updated:1, failed:0` | pass | 3 |
| delete_node | asset 5:4, 5:18 keep / 5:19 delete | `{node_ids:[5:19]}` | deleted 1 | `deleted:1` | pass | 4 |
| list_comments | none | `{}` | PAT message | `file_key required on first use in this file` | note | 1 |
| reply_comment | none | `{comment_id:"0", message:"suite preview only"}` | preview | `file_key required on first use` | note | 1 |
| reveal | none | not run | n/a | card only | note | - |
| checkpoint | none | `{}` | checkpoint name | `PluginOS · Cowork (Steve) · checkpoint` | pass | 1312 |
| revert | asset 5:9, text 5:20 | rename -> `.../7`; `revert {entry:".../7"}` | restored 1 | `restored:1, skipped:[], manual:[]`; journal `reverted:true` | pass | 3 |
| journal | none | `{limit:4}` | entries | 4 entries newest first | pass | 3 |
| screenshot | asset 5:2 | `{node_id:"5:2"}` | png + dims | `width:1080 height:1080 bytes:8695` | pass | 49 |
| overview | none | `{}` | editor summary | `editor_type:buzz`, 1 page, 0 variables/styles | pass | 1 |
| buzz_bulk_fill | template asset 5:13 with text `Title`, `Subtitle` | `{template_id:"5:13", rows:"[{\"Title\":..,\"Subtitle\":..} x3]"}` (rows is a JSON string) | 3 copies | `created:["5:23","5:26","5:29"], created_count:3, skipped_fields:[]`; copies in Row 1, texts filled; copies kept | pass | 23 |

Cards: suite_label (after the fix), parent = asset id.

## Issues found

1. `suite_label` recipe failed on first attempts in FigJam (parent = section) and Slides (parent = slide): `Execution failed: in set_layoutSizingHorizontal: node must be an auto-layout frame or a child of an auto-layout frame (journal_entry .../10, partial)`. Controller fixed the recipe later; it worked in Buzz. FigJam and Slides cards were built with execute_figma. No stray nodes were left; each failure still wrote a partial journal entry.
2. `board_to_table` creates the table at page top level (1770,860 in FigJam), not near the source stickies. The table has 5 rows x 3 cols of cells for 4 stickies in a 2x2 layout (`rows:4`); content not inspected beyond that.
3. `screenshot` takes `node_id` only; `node_ids` returns `no_target`. Params for `screenshot`, `overview`, `board_to_table`, `audit_deck`, `buzz_bulk_fill` are not in `list_operations` output (it takes no `file`, defaults to the figma editor, and "all" is cut at 31 of 63). `buzz_bulk_fill` params were found through errors (`rows` must be a JSON string, then `template_id`).
4. `set_text` on a sticky returns a `journal_entry` id but the journal row has `nodes:0` (by design); in Slides/Buzz it reports `nodes:1`.
5. FigJam stickies cannot be resized (`sticky.resize` threw), so fixtures are laid out on a 260 px grid.
6. A readOnly `execute_figma` using `getNodeByIdAsync` on a TABLE id timed out twice (5000 ms, then "Unable to establish connection to Figma after 10 seconds"); later calls without it worked. Not isolated further.
7. `list_comments` / `reply_comment`: `syn_*` file ids from `list_files` are not usable as `file_key`; with one, the PAT call returns not-found/no-access, so PAT configuration cannot be told apart from a bad key.
8. `buzz_bulk_fill` copies keep the template's name (`Suite · buzz_bulk_fill`), so the four assets are indistinguishable by name.
