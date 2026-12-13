# PluginOS benchmarks (1.0.0-beta.5)

Measured 2026-12-13 on Dimi's Mac (Figma desktop), with `scripts/bench/run-bench.mjs`. The harness is a real MCP client over stdio (the same way Claude and Cursor connect), started as `npx -y pluginos@next`. Each task ran 3 times; wall time is the median. Raw runs: [`bench-data/`](bench-data/).

- **Wall time:** from the tool call leaving the client to the answer arriving. It includes the MCP hop, the daemon and the plugin.
- **Size:** the characters of text content the model receives. **Tokens** are an estimate (characters / 4). Images are counted separately: a PNG costs about width × height / 750 tokens in Claude.
- Files: a real working file (name withheld, page with **1,062 nodes**, read-only) and the smoke files.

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

Not measured yet: the official server was not connected in this session. To run the same tasks against it:

1. In Figma desktop, turn on the desktop MCP server (Dev Mode, then "Enable desktop MCP server"). It listens on `http://127.0.0.1:3845/mcp`.
2. Write a task file using its tools (`get_metadata`, `get_design_context`, `get_variable_defs`, `get_screenshot`) on the same nodes (`19:244` in that file, the 1,062-node page).
3. Run `node scripts/bench/run-bench.mjs <tasks.json> <out.json> http://127.0.0.1:3845/mcp` and add a column to the table above.

Compare answers, not calls. For "find hard-coded styles on this page", count every call and every token the official server needs until the agent can list the findings.

## Caveats

- Token counts are estimates (characters / 4); exact counts depend on the model's tokenizer.
- Some clients also pass `structuredContent` (the same data again) to the model. The numbers above count the text content once.
- Times are from one machine with Figma desktop running; the plugin time (`_duration_ms`) is usually 80–95% of wall time.
