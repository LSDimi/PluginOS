<p align="center">
  <img src="PluginOS.png" alt="PluginOS" width="100%">
</p>

<h1 align="center">PluginOS</h1>

<p align="center">
  <strong>Let your AI agent work in Figma: audit, fix and build through 62 tested operations, with short answers instead of raw design data.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/pluginos"><img src="https://img.shields.io/npm/v/pluginos.svg" alt="npm version"></a>
  <a href="https://github.com/LSDimi/pluginos/releases/latest"><img src="https://img.shields.io/github/v/release/LSDimi/pluginos?include_prereleases&label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <a href="https://glama.ai/mcp/servers/LSDimi/PluginOS"><img src="https://glama.ai/mcp/servers/LSDimi/PluginOS/badges/score.svg" alt="LSDimi/PluginOS MCP server on Glama" height="20"></a>
  <a href="https://lobehub.com/mcp/lsdimi-pluginos"><img src="https://lobehub.com/badge/mcp/lsdimi-pluginos" alt="PluginOS MCP server on LobeHub" height="20"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-you-can-ask">What you can ask</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#compared-with-figmas-mcp-server">Benchmarks</a> ·
  <a href="REFERENCE.md">Reference</a>
</p>

<!-- LAUNCH: demo clip -->

PluginOS connects AI agents (Claude Code, Claude Desktop, Cursor and any other MCP client) to the Figma files you have open. The agent asks for an operation by name, such as "check contrast on this page" or "rename these layers", and a plugin inside Figma runs it and sends back a short summary. It works in Figma Design, FigJam, Slides and Buzz, runs on your own computer, and needs no PluginOS account.

Built by [Dimitrios Arapis](https://arapis.de). The story behind it: [arapis.de/work/open-tooling](https://arapis.de/work/open-tooling).

## Why PluginOS

- **Answers, not data dumps.** Checking a whole page for hard-coded styles takes one call and about 6,300 tokens. Doing the same through Figma's own MCP server took 157 calls and about 106,000 tokens ([numbers below](#compared-with-figmas-mcp-server)).
- **62 tested operations.** Lint, accessibility, tokens, layout, typography, drawing, motion, shaders, comments and bulk edits, each one tested against real Figma files. For anything else the agent can run its own plugin code.
- **Safe to let loose.** Big edits show a plan first, a version-history checkpoint is saved before the first change, and every change can be reverted. The agent never moves your page, selection or viewport while you work.
- **All four Figma editors.** Design, FigJam, Slides and Buzz, each with its own operations.
- **One server for all your agents.** Claude, Cursor and any other client share one local server, each working in the file it chose.
- **Local and private.** Everything runs on your machine. No account, no telemetry.

## Install

PluginOS has two parts: a server that runs next to your agent, and the **PluginOS Bridge** plugin that runs inside Figma. Setup takes a few minutes.

### 1. Add PluginOS to your agent

| You use             | Do this                                                                                                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude Code**     | Run `/plugin marketplace add LSDimi/pluginos`, then `/plugin install pluginos`                                                                                                                                                                             |
| **Claude Desktop**  | Download [`pluginos-claude-desktop.zip`](https://github.com/LSDimi/pluginos/releases/latest/download/pluginos-claude-desktop.zip). It holds `pluginos.mcpb` (double-click it and choose Install), the Bridge plugin and a short guide. No terminal needed. |
| **Cursor**          | Use the **Add to Cursor** button in the config block below, or run `npx pluginos setup`, which also sets up the Figma plugin                                                                                                                               |
| **ChatGPT desktop** | **Settings → MCP servers → Add server**, choose STDIO, command `npx -y pluginos@latest`                                                                                                                                                                    |
| **Codex**           | Run `codex mcp add pluginos -- npx -y pluginos@latest`                                                                                                                                                                                                     |
| **Anything else**   | Run `npx pluginos install --with-agent generic` and paste the config it prints into your client                                                                                                                                                            |

PluginOS is in the MCP Registry as `io.github.LSDimi/pluginos` and listed on [Glama](https://glama.ai/mcp/servers/LSDimi/PluginOS), [LobeHub](https://lobehub.com/mcp/lsdimi-pluginos) and [mcpservers.org](https://mcpservers.org/servers/lsdimi/pluginos). The Anthropic directory listing is coming soon. <!-- LAUNCH: replace with the live link --> Web apps (ChatGPT or Claude in a browser tab) are not supported: they cannot reach servers on your computer.

<details>
<summary><strong>Cursor or another client: the config block</strong></summary>

<!-- cursor-deeplink:start -->

```json
{
  "mcpServers": {
    "pluginos": {
      "command": "npx",
      "args": ["-y", "pluginos@1.0.0"]
    }
  }
}
```

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=pluginos&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsInBsdWdpbm9zQDEuMC4wIl19)

<!-- cursor-deeplink:end -->

In Cursor, add the [agent rules](REFERENCE.md#agent-rules) to `.cursorrules` so it prefers PluginOS over other Figma tools.

</details>

### 2. Add the Bridge plugin to Figma

**From Figma Community:** in review. <!-- LAUNCH: replace with the live link -->

**With Claude Desktop:** the zip from step 1 has the plugin in its `PluginOS for Figma` folder. In Figma, choose **Actions → Plugins & widgets → Import from manifest…** (or **Plugins → Development → Import plugin from manifest…**) and pick the `manifest.json` in that folder. `Start here.txt` in the zip walks through it.

**From your terminal (one command, then import once):**

<!-- bridge-install:start -->

If you installed PluginOS with Claude Code or Cursor, install the Figma plugin from the same version:

```bash
npx -y pluginos@1.0.0 install
```

Then in Figma: **Plugins → Development → Import plugin from manifest…** and choose `~/.pluginos/bridge/manifest.json`.

<!-- bridge-install:end -->

`npx pluginos setup` does this and also adds PluginOS to Cursor and Claude Code. On a Mac the `.pluginos` folder is hidden in the file picker: press ⌘⇧G and paste the path the command printed. You import the plugin only once: when a newer PluginOS server starts, it refreshes these files, and Figma uses them the next time you run the plugin. Importing needs the Figma desktop app.

Other apps without a terminal: download `pluginos-bridge-v<version>.zip` from the [latest release](https://github.com/LSDimi/pluginos/releases/latest), unzip it and import the `manifest.json` inside.

### 3. Check that it works

1. In Figma, open **Plugins → PluginOS Bridge**. The status pill turns green ("Connected").
2. Ask your agent: _"What's in my open Figma file?"_

Stuck? Run `npx pluginos doctor`, or see [troubleshooting](INSTALL.md#troubleshooting). Full steps for every client, upgrading from 0.x and team-wide installs are in [INSTALL.md](INSTALL.md).

## What you can ask

> "Audit this page against our design system and list what's off."

> "Check contrast and touch targets on the selected frames."

> "List the hard-coded colours on this page and how often each one is used."

> "Rename the default-named layers on this page."

> "Which layers are animated, and are any durations too long?"

> "Turn the stickies in this FigJam section into a table."

> "Check this Slides deck for empty slides and text that's too small."

What the 62 operations cover:

| Area                  | Examples                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| Audit and lint        | `validate_ds_compliance`, `lint_styles`, `lint_detached`, `check_contrast`, `audit_spacing`, `audit_slots` |
| Read and map          | `overview`, `screenshot`, `list_variables`, `export_tokens`, `extract_css`, `export_annotations`           |
| Edit in bulk          | `rename_layers`, `set_fills`, `set_text`, `create_frame`, `convert_to_grid`, `fill_slot`                   |
| Draw, motion, shaders | `apply_stroke_style`, `create_repeat`, `audit_motion`, `create_stagger`, `export_motion`, `apply_shader`   |
| FigJam, Slides, Buzz  | `board_to_table`, `audit_deck`, `buzz_bulk_fill`                                                           |
| Undo and review       | `checkpoint`, `journal`, `revert`, `reveal`, `list_comments`, `reply_comment`                              |

The full list, with what each operation does, is in the [reference](REFERENCE.md#available-operations-62). Agents find the right one on their own through `list_operations`.

## How it works

```
Your agent ── MCP ──> PluginOS server ── WebSocket ──> PluginOS Bridge ──> Figma
Claude, Cursor        on your computer    localhost       plugin in each     your open
and others            6 tools             only            open file          files
```

The server gives your agent just six tools. One of them, `run_operation`, runs any of the 62 operations by name, so the agent doesn't have to load a long list of tool definitions on every turn. The Bridge plugin does the work inside Figma with Figma's plugin API and sends back a summary sized for an agent, such as counts, IDs and what to look at next.

When no operation fits, the agent can send its own plugin code through `execute_figma`. Code you want to reuse can be saved as a recipe and run by name later.

### Safe by default

- Writes to more than 25 layers or more than one page return a **plan** first and change nothing until the agent applies it.
- Before an agent's first change to a file, PluginOS saves a **checkpoint** in Figma's version history.
- **`revert`** undoes the agent's changes, and skips anything a person has edited since.
- The agent can't change your page, selection or viewport. It only shows you something when you ask it to.

Details: [safe writes](REFERENCE.md#safe-writes).

## Compared with Figma's MCP server

We ran the same tasks through PluginOS and through Figma's own desktop MCP server on the same test files ([method and raw data](docs/testing/benchmarks.md#comparing-with-the-official-figma-mcp-server)).

| Task                                     | PluginOS                     | Figma's MCP server                    |
| ---------------------------------------- | ---------------------------- | ------------------------------------- |
| Check a whole page for hard-coded styles | 1 call, 75 ms, ~6,300 tokens | 157 calls, 56 s, ~106,000 tokens      |
| Find the animations on a page            | 1 call, 30 ms, ~500 tokens   | 92 calls, 26 s, ~22,000 tokens        |
| Map a file                               | ~114 tokens                  | ~15,000 tokens                        |
| Read a FigJam board                      | ~70–90 tokens                | ~2,600 tokens plus an image           |
| Slides and Buzz files                    | Supported                    | Not supported                         |
| Turn one frame into React code           | CSS properties only          | Better: code, styles and a screenshot |

Figma's server answers page questions one layer at a time, and the agent has to work out the answer from the raw data. The two work well together: Figma's server for building code from a design, PluginOS for checking and fixing the files. Figma's side of the whole-page tests ran once, because its server stopped answering after 200 calls in a day.

## Contributing

Bug reports and ideas are welcome in [issues](https://github.com/LSDimi/pluginos/issues). To build and test from source, see [CONTRIBUTING.md](CONTRIBUTING.md). Adding an operation takes one file: see [adding custom operations](REFERENCE.md#adding-custom-operations).

## Appendix

The [reference](REFERENCE.md) has the rest:

- [All 62 operations](REFERENCE.md#available-operations-62) and the [editors](REFERENCE.md#editors) they run in
- [Saved recipes](REFERENCE.md#saved-recipes) and [exported files](REFERENCE.md#exported-files)
- [Long calls, progress and partial scans](REFERENCE.md#long-calls-progress-cancel-and-partial-scans)
- [Safe writes](REFERENCE.md#safe-writes) and [comments through the REST API](REFERENCE.md#comments-rest)
- [One shared server for many sessions](REFERENCE.md#one-shared-server)
- [Agent rules](REFERENCE.md#agent-rules) for Cursor and other clients
- [Architecture](REFERENCE.md#architecture) and [development](REFERENCE.md#development)

## License

[MIT](LICENSE)
