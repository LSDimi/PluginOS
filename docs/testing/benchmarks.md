# PluginOS benchmarks (1.0.0-beta.5, re-run on 1.0.0-beta.7)

Measured 2026-12-13 on Dimi's Mac (Figma desktop), with `scripts/bench/run-bench.mjs`. The harness is a real MCP client over stdio (the same way Claude and Cursor connect), started as `npx -y pluginos@next`. Each task ran 3 times; wall time is the median. Raw runs: [`bench-data/`](bench-data/).

- **Wall time:** from the tool call leaving the client to the answer arriving. It includes the MCP hop, the daemon and the plugin.
- **Size:** the characters of text content the model receives. **Tokens** are an estimate (characters / 4). Images are counted separately: a PNG costs about width × height / 750 tokens in Claude.
- Files: a real working file (name withheld, page with **1,062 nodes**, read-only) and the smoke files.

## Re-run on 1.0.0-beta.7 (2026-12-14)

The smoke-file tasks and the PluginOS side of the comparison ran again on 1.0.0-beta.7 (3 runs each, medians; raw runs in [`bench-data/beta7/`](bench-data/beta7/)). 0 errors in 45 runs. Results match beta.5/beta.6 within timing noise; token counts are identical.

| Task | Calls | Wall ms | Tokens (est.) |
|---|---|---|---|
| Fixed cost: 6 tools + instructions | - | connect 351–632 | ~2,472 |
| Map the smoke file (`overview`) | 1 | 11 | ~114 |
| Lint the whole page (`lint_styles`) | 1 | 69 | ~6,262 |
| Contrast on the whole page | 1 | 33 | ~6,288 |
| Animations on the page (`audit_motion`) | 1 | 28 | ~508 |
| Strokes / slots on the page | 1 | 13 / 5 | ~340 / ~156 |
| Lint one frame | 1 | 6 | ~431 |
| CSS for one frame | 1 | 4 | ~55 |
| Variables | 1 | 5 | ~86 |
| Screenshot (Design / FigJam / Slides / Buzz) | 1 | 42 / 48 / 33 / 48 | image ~609 / ~673 / ~480 / ~853 |
| FigJam: map / read stickies | 1 | 6 / 7 | ~72 / ~91 |
| Slides: `audit_deck` | 1 | 4 | ~261 |
| Buzz: read text | 1 | 9 | ~696 |

Not re-run: the tasks on the private 1,062-node file (it was not open) and the Figma MCP side (unchanged server, 200-call daily limit).

## Fixed cost per session

| | Value |
|---|---|
| MCP tools exposed | 6 |
| Tool definitions + server instructions | 9,723 chars, ~2,431 tokens |
| Connect (spawn + initialize) | 366–636 ms |

Operations are discovered on demand: the category list plus one category costs ~397 tokens, the first time only.

## Tasks

| Task | Calls | Wall ms (median) | Chars | Tokens (est.) | Images |
|---|---|---|---|---|---|
| Discover what PluginOS can do (categories, then one category) | 2 | 37 | 1,585 | ~397 | 0 |
| Map an unfamiliar file (`overview`) | 1 | 9 | 661 | ~165 | 0 |
| Find hard-coded styles on a 1,062-node page (`lint_styles`) | 1 | 85 | 23,565 | ~5,891 | 0 |
| Check text contrast on the whole page (`check_contrast`) | 1 | 41 | 24,972 | ~6,243 | 0 |
| Find detached instances on the page (`lint_detached`) | 1 | 13 | 134 | ~34 | 0 |
| List the file's variables (`list_variables`) | 1 | 11 | 151 | ~38 | 0 |
| Look at one section (`screenshot`, 800 px PNG, 45 KB) | 1 | 29 | 138 | ~35 | 1 (~800×283) |
| Custom question via `execute_figma` (text layers per section) | 1 | 15 | 888 | ~222 | 0 |
| Map the smoke file (`overview`) | 1 | 11 | 455 | ~114 | 0 |
| Audit animations on the page (`audit_motion`) | 1 | 48 | 2,033 | ~508 | 0 |
| Audit strokes and brushes on the page (`audit_strokes`) | 1 | 15 | 1,360 | ~340 | 0 |
| Find grid layouts and grid candidates (`audit_grid_layouts`) | 1 | 16 | 525 | ~131 | 0 |
| List component slots (`audit_slots`) | 1 | 7 | 623 | ~156 | 0 |
| Map a FigJam board (`overview`) | 1 | 3 | 291 | ~73 | 0 |
| Audit a Slides deck (`audit_deck`) | 1 | 4 | 1,274 | ~319 | 0 |

## The same page as raw data (baseline)

How much the agent would have to read to answer the same questions without pre-built operations. Both numbers are for the same 1,062-node page in that file, measured inside Figma:

| Representation | Chars | Tokens (est.) |
|---|---|---|
| Node tree as metadata XML (id, name, type, x, y, width, height per node; the shape of a "get metadata" call) | 106,581 | ~26,600 |
| Node tree as JSON with the style-relevant properties (fills, strokes, effects, style ids, bound variables, text, layout) | 446,003 | ~111,500 |
| PluginOS `overview` (whole file) | 661 | ~165 |
| PluginOS `lint_styles` (every finding on the page) | 23,565 | ~5,891 |

A lint question answered from raw properties needs ~111k tokens of input before reasoning, while `lint_styles` returns every finding in ~5.9k. Over a raw dump that is 19× fewer tokens for the full answer, and 160× fewer for the overview against the metadata XML.

## Comparing with the official Figma MCP server

Measured 2026-12-13 and 2026-12-14 against Figma's desktop MCP server (`http://127.0.0.1:3845/mcp`) on the four smoke files, with PluginOS 1.0.0-beta.6. Each task ran 3 times on each server; wall time is the median. Task files: [`scripts/bench/compare/`](../../scripts/bench/compare/). Raw runs: [`bench-data/compare/`](bench-data/compare/).

Each row is the calls an agent needs before it can answer. The Figma server has no file argument: it reads the file in front in Figma desktop. It has no write tools, so only read tasks are compared.

**Status:** all four files measured on 2026-12-13 and 2026-12-14. Figma's server stopped answering after 200 calls on the first day ("Rate limit exceeded, please try again tomorrow"), so the rest ran the next day. It does not support Slides or Buzz files at all.

### Fixed cost per session

| | PluginOS | Figma desktop MCP |
|---|---|---|
| Tools exposed | 6 | 10 in a Design file, 6 in FigJam (only `get_figjam` and `get_screenshot` work there) |
| Tool definitions + server instructions | 9,886 chars, ~2,472 tokens | 20,269 chars, ~5,067 tokens (Design); 11,924 chars, ~2,981 tokens (FigJam) |
| Connect (initialize) | 349–561 ms (spawns `npx`) | 33–40 ms (already running in Figma) |
| Calls per day | no limit | 200 observed, then refused until the next day |
| Editors | Design, FigJam, Slides, Buzz | Design, FigJam (and Make); Slides and Buzz refused |

### Design file ("PluginOS smoke", 622 nodes on the page)

| Task | PluginOS calls | PluginOS ms | PluginOS tokens (est.) | Figma calls | Figma ms | Figma tokens (est.) | Notes |
|---|---|---|---|---|---|---|---|
| Map the file | 1 (`overview`) | 99 | ~114 | 2 (`get_metadata` ×2) | 507 | ~14,982 | Figma returns the whole page as XML. |
| Code for one frame | 1 (`extract_css`) | 4 | ~55 | 1 (`get_design_context`) | 626 | ~764 + image ~124 | Figma's strength: React + Tailwind code, the styles used and a screenshot. PluginOS gives CSS properties only. |
| Hard-coded styles in one frame | 1 (`lint_styles`) | 5 | ~431 | 2 (`get_design_context`, `get_variable_defs`) | 498 | ~821 + image ~124 | Figma gives the values; the agent works out which are not bound to a style. |
| Hard-coded styles on the page | 1 (`lint_styles`, page) | 75 | ~6,262 (every finding) | 157 (see below) | 55,723 | ~106,232 | Figma refuses a page node ("This node type is not supported"). |
| Text contrast on the page | 1 (`check_contrast`) | 31 | ~6,288 | same walk | | | Needs the same page walk; no contrast data in it. |
| Strokes on the page | 1 (`audit_strokes`) | 13 | ~340 | same walk | | | |
| Component slots on the page | 1 (`audit_slots`) | 5 | ~156 | same walk | | | |
| Animations on the page | 1 (`audit_motion`) | 30 | ~508 | 92 (see below) | 25,919 | ~22,354 | `get_motion_context` refuses the page ("is a canvas, nothing selected"), so it runs once per top-level node. Measured once (quota). Figma returns keyframes as CSS and Motion code; PluginOS returns the audit. |
| Variables in use | 1 (`list_variables`) | 5 | ~86 | 1 (`get_variable_defs`) | 251 | ~93 | Even. |
| Look at one section | 1 (`screenshot`, 571×800) | 38 | ~26 + image ~609 | 1 (`get_screenshot`, 730×1024) | 287 | ~49 + image ~997 | Even; Figma's image is larger by default. |

**The page walk.** To answer a page question with Figma's server, an agent follows its own instructions: `get_metadata` on the page, then `get_design_context` on every top-level node. Sections come back as a sparse outline that says to call again on each child, so the walk does that too. Replayed by [`scripts/bench/figma-page-walk.mjs`](../../scripts/bench/figma-page-walk.mjs) with screenshots turned off (the cheaper option), once:

- 157 calls, 55.7 s, ~106,232 tokens (median call 263 ms).
- 151 answered. One node type was refused (a text on a path), and the last 5 calls hit the daily limit.
- The result is code and values for every node. The agent still has to read ~106k tokens and work out the findings itself. PluginOS returns the findings in one call: 75 ms and ~6.3k tokens for `lint_styles`.

**The animation walk** works the same way with `get_motion_context` (recursive) on every top-level node: 92 calls, 25.9 s, ~22,354 tokens, no errors. ~14,900 of those tokens are the page outline from `get_metadata`. PluginOS `audit_motion` answers in 1 call: 30 ms, ~508 tokens.

### FigJam, Slides and Buzz

FigJam: median of 3 runs on each server. Slides and Buzz: Figma's server refused every call, so it ran once there; the refusal takes 1–5 ms.

| File | Task | PluginOS calls | PluginOS ms | PluginOS tokens (est.) | Figma calls | Figma ms | Figma tokens (est.) |
|---|---|---|---|---|---|---|---|
| FigJam | Map the board | 1 (`overview`) | 6 | ~72 | 1 (`get_figjam` on the page; `get_metadata` is refused in FigJam) | 299 | ~2,638 + image ~1,095 (1024×802) |
| FigJam | Read every sticky | 1 (`execute_figma`) | 9 | ~91 | 1 (`get_figjam`) | 291 | ~2,577 + image ~1,103 (1024×808) |
| FigJam | Look at the section | 1 (`screenshot`, 800×631) | 54 | ~25 + image ~673 | 1 (`get_screenshot`) | 302 | ~49 + image ~1,103 (1024×808) |
| Slides | Map the deck | 1 (`overview`) | 15 | ~86 | refused | | "only available for design, FigJam, and Make files" |
| Slides | Audit the deck (14 slides) | 1 (`audit_deck`) | 6 | ~261 | refused | | |
| Slides | Look at slide 1 | 1 (`screenshot`, 800×450) | 36 | ~22 + image ~480 | refused | | |
| Buzz | Map the file | 1 (`overview`) | 8 | ~71 | refused | | same message |
| Buzz | Read every text in the assets | 1 (`execute_figma`) | 9 | ~696 | refused | | |
| Buzz | Look at one asset | 1 (`screenshot`, 800×800) | 51 | ~27 + image ~853 | refused | | |

### Running it again

1. In Figma desktop, turn on the desktop MCP server (Dev Mode, then "Enable desktop MCP server").
2. Bring the file to the front, then run its pair of task files, for example:
   `node scripts/bench/run-bench.mjs scripts/bench/compare/design-figma.json out.json http://127.0.0.1:3845/mcp`
   `node scripts/bench/run-bench.mjs scripts/bench/compare/design-pluginos.json out.json`
3. For a page question: `node scripts/bench/figma-page-walk.mjs out.json 0:1 page_walk get_design_context`.
4. Keep the Figma side under 200 calls a day (one page walk on this file is 157; the animation walk is 92).

Compare answers, not calls: count every call and every token each server needs before the agent can give the answer.

## Caveats

- Token counts are estimates (characters / 4); exact counts depend on the model's tokenizer.
- Some clients also pass `structuredContent` (the same data again) to the model. The numbers above count the text content once.
- Image tokens are estimated as width × height / 750.
- Times are from one machine with Figma desktop running; the plugin time (`_duration_ms`) is usually 80–95% of wall time.
