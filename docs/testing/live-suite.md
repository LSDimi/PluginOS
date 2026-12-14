# PluginOS live test suite (1.0)

A visible, repeatable test of every operation in a real Figma file in each editor. Unlike the unit tests, results **stay on the canvas** so a person can open the file and see what each operation did.

Run it on the smoke files only (never on a real project file):

| Editor | File | Ops listed | Suite location |
|---|---|---|---|
| Figma Design | `PluginOS smoke` | 59 + recipes | Sections named `Suite · <group>` to the right of the existing content (x ≥ 1400) |
| FigJam | `Smoke - Figjam` | 12 | Section `Suite · FigJam` |
| Slides | `Smoke - Slides` | 12 | New slides named `Suite · …` in a new row |
| Buzz | `Smoke - Buzz` | 12 | New assets named `Suite · …` |

Per-group results: [`live-suite/`](live-suite/). Benchmarks: [`benchmarks.md`](benchmarks.md).

## Conventions

1. **One cell per operation.** A cell is a frame named `<op>` inside the group's section. It holds the fixture the op acts on and a result card.
2. **Fixtures are built for the test**, in the cell, with `execute_figma`. An op acts only on its fixture (`node_ids`, or `scope: "selection"` is not used because tests never change the user's selection). Page-scope reads are allowed and noted as such.
3. **Nothing is reverted**, except in the `revert` test itself. For a write, the cell shows the after-state; where the change is not obvious, the cell keeps an untouched copy labelled `before`.
4. **Result card.** Every cell ends with the `suite_label` recipe: `run_operation({ name: "suite_label", params: { title, status: "pass"|"fail"|"note", details, parent_id } })`. `details` holds the key numbers from the response (counts, ids, errors).
5. **Pass means** the response has the documented shape, the numbers match the fixture, and the canvas shows the expected change. A documented refusal (`unsupported`, `unsupported_editor`, `requires_confirm`, a plan) counts as pass when it is the expected outcome.
6. **Not run live, by design** (card status `note`): `reply_comment` with `confirm: true` (posts publicly as the user; the preview without `confirm` is tested), `reveal` (moves the user's view and selection), and ops needing an Enterprise library or a PAT that is not configured.
7. **Metrics.** Every call records `_duration_ms` (plugin time), wall time where measurable, and the response size in characters (tokens ≈ chars / 4). These feed `benchmarks.md`.
8. **Leave everything else alone.** Never edit nodes outside the suite sections. In `PluginOS smoke` the existing frames (Smoke A, Smoke Bulk, components, the `Text on path` probe leftover) stay as they are.

## Re-running

Delete the `Suite · …` sections (Design, FigJam) or slides/assets (Slides, Buzz), then follow the per-group files in order. Each row there gives the fixture, the call and the expected result.

## Cleanup ops on 1.0.0-beta.8, 2026-12-14

Re-check of the beta.7 fails after #98, in section `Suite b8 · cleanup descend` (`PluginOS smoke`), each op given only the fixture frame's id:

| Op | Result |
|---|---|
| `remove_hidden` | removed the 2 hidden layers inside the frame; the hidden layer inside the instance listed in `skipped` |
| `round_values` | rounded 11 values (x, y, width on 3 layers; width and height inside the instance); the instance layer's x/y listed in `skipped` |
| `rename_layers` | renamed 4 (3 in the frame, 1 inside the instance) |
| `populate_text` | populated 1 |
| `normalize_effects` | dry run found 1 group of 3 identical shadows |
| `remove_hidden` on a frame holding 30 hidden layers | returned a plan (30 nodes), nothing removed |

All pass. `analyze_overrides` (issue 7) stays open for 1.0.1.

## Results — 1.0.0-beta.7, 2026-12-14

Re-run beside the beta.5 suite (sections, slides and assets named `Suite b7 · …`). Details: [beta7-results.md](live-suite/beta7-results.md).

| Group | Pass | Note | Fail |
|---|---|---|---|
| Quality | 21 | 1 | 3 |
| Tokens, layout, content, collab | 18 | 5 | 0 |
| Draw, motion, shaders, recipes | 16 | 4 | 0 |
| FigJam | 10 | 3 | 0 |
| Slides | 8 | 4 | 0 |
| Buzz | 9 | 3 | 0 |
| **Total** | **82** | **20** | **3** |

- Fixed since beta.5: issues 1, 2, 3, 4, 6, 8, 9 and 11. Issue 5 changed: a frame animated only through children now exports.
- Fails: `analyze_overrides` (issue 7, still open) and `remove_hidden` / `round_values` with a frame in `node_ids` (they act on the given nodes only, as documented for write ops; the children are not cleaned). `rename_layers`, `populate_text` and `normalize_effects` behave the same (notes).
- Not verified on beta.7: the Slides `delete_node` refusal (the run was blocked by the agent's permission check, not by PluginOS); comments still need each file's URL.

## Results — 1.0.0-beta.5, 2026-12-13

| Group | File | Pass | Note | Fail | Details |
|---|---|---|---|---|---|
| Quality (lint, accessibility, components, cleanup, colors, typography) | PluginOS smoke | 18 | 4 | 0 | [design-quality.md](live-suite/design-quality.md) |
| Tokens, layout, content, export, annotations, collab | PluginOS smoke | 17 | 5 | 1 | [design-tokens-layout-collab.md](live-suite/design-tokens-layout-collab.md) |
| Draw, motion, shaders, recipes | PluginOS smoke | 18 | 2 | 0 | [design-draw-motion-shaders-recipes.md](live-suite/design-draw-motion-shaders-recipes.md) |
| FigJam | Smoke - Figjam | 10 | 3 | 0 | [figjam-slides-buzz.md](live-suite/figjam-slides-buzz.md) |
| Slides | Smoke - Slides | 9 | 3 | 0 | same file |
| Buzz | Smoke - Buzz | 9 | 3 | 0 | same file |

Notes are by design (comments need each file's URL on first use, `reveal` not run, Enterprise-only theme overrides, no shader reachable). The one fail (`audit_slots` with `node_ids`) is issue 1 below.

### Issues found

| # | Op(s) | What happens | Severity |
|---|---|---|---|
| 1 | every scan op (`lint_styles`, `check_contrast`, `audit_slots`, …) | With `node_ids` or a selection, only the given nodes are checked, not their children: a selected frame reports 0 issues. Page scope works. Pre-existing since 0.8. | High: breaks "select a frame and audit it" |
| 2 | `list_operations({category:"all"})` | In Design the 48 KB cap cuts it to 31 of 63 ops, and the hint talks about scope/node_ids, which this tool does not take. | Medium |
| 3 | `lint_detached`, `validate_ds_compliance` | A detached copy is matched by the instance's layer name, not the main component's name; a renamed instance's detached copy is missed. | Medium |
| 4 | `clone_node`, `create_frame` | The clone lands on the page root, not in the source's parent; `create_frame` has no parent param. | Medium |
| 5 | `export_motion` | A frame animated only through a child's keyframes returns `export_failed`, not `not_animated`. A frame inside a section returns `not_top_level` (Figma limit, clear error). | Low |
| 6 | `list_fonts` | Text with mixed styles reports family `"mixed"` with no styles. | Low |
| 7 | `analyze_overrides` | A plain rename counts as an override; `overrideCount` 2 while 4 fields are listed. | Low |
| 8 | `board_to_table` | The table lands at the page root when the stickies sit in a section. | Low |
| 9 | `buzz_bulk_fill` | Copies keep the template's name. | Low |
| 10 | `list_comments` / `reply_comment` | Not a bug: the first call per file needs the file URL (`figma.fileKey` is not given to this plugin). The suite had no URLs, so comments stay untested; paste each smoke file's URL to test them. | Note |
| 11 | panel | Light panel in a dark Figma (all editors). Fix on `fix/panel-theme`, waiting for a live check. | Medium |
