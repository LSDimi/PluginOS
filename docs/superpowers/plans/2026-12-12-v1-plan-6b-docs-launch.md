# PluginOS 1.0 Plan 6b: Docs, Onboarding and Launch Kit

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Marketplace-first onboarding docs, a first-run hint that names the next step, and a launch kit Dimi can publish from.

**Architecture:** Docs-only plus one server string. Task A (INSTALL, claude-plugin README, first-run hint, launch kit drafts) runs while Plan 4 is in flight; Task B (README top) runs after Plan 4's Task 9 lands, because both edit README.md.

**Spec:** `docs/superpowers/specs/2026-12-09-pluginos-1.0-release-design.md` sections 5.6–5.8 (existing users, onboarding docs, launch) and 7 (what needs Dimi). Listing facts: `docs/launch/listings.md`.

## Global Constraints

- Marketplace-first everywhere: Claude Code marketplace (`/plugin marketplace add LSDimi/pluginos`, `/plugin install pluginos`), Anthropic directory (Claude Desktop), Cursor marketplace, Figma Community for the bridge plugin. Manual paths (`npx pluginos install`, `.mcpb`, import from manifest) come after, under "Manual setup".
- No listing is live yet ("Nothing here has been submitted", listings.md). Every listing link or badge that is not live yet carries the status text `Coming with 1.0` and an HTML comment `<!-- LAUNCH: replace with the live link -->`, so Dimi swaps it at launch. Never claim a listing is live.
- Claude.ai web cannot reach local MCP servers: keep that note.
- Troubleshooting is one command: `npx pluginos doctor`. Never tell users to kill processes.
- Remove stale 0.x/0.7 text (pins like `pluginos@0.7`, "5 MCP tools", per-session servers). Keep the "Upgrading from 0.x" section.
- Author link: Dimi's LinkedIn on README (spec 8); support: GitHub Issues.
- Writing: plain, direct, short sentences; no marketing superlatives; no em-dash chains.
- Commits: Conventional Commits, no attribution lines. Never push.

## Review Focus

1. A new user with Claude Desktop and no terminal can follow INSTALL top to bottom without hitting a dead link (no-terminal path stays: `.mcpb`/`.dxt` download until the directory listing is live).
2. An existing 0.x user finds the upgrade path in one place (INSTALL "Upgrading from 0.x") and it ends with `npx pluginos doctor`.
3. The first tool result with no file connected tells the agent the exact next step (open the plugin; install it from Figma Community or with `npx pluginos install`).

---

### Task A: INSTALL, plugin README, first-run hint, launch kit drafts

**Files:** `INSTALL.md`, `packages/claude-plugin/README.md`, `packages/mcp-server/src/targeting.ts` (`NO_PLUGIN_TEXT`) and tests pinning it, `docs/launch/demo-script.md`, `docs/launch/case-study.md`, `docs/launch/release-notes-1.0.0.md`.

- INSTALL.md sections in this order: intro (what you install: an MCP server for your agent + the Figma bridge plugin) → Claude Code → Claude Desktop → Cursor → Figma plugin → Verify (`get_status`, "what's in my open Figma file?") → Upgrading from 0.x → Troubleshooting (= `npx pluginos doctor`, then the existing specific cases) → One shared server → Manual setup (any other MCP host, `npx pluginos install`, `.mcpb`) → For teams → Development (link CONTRIBUTING.md). Keep every existing fact that is still true (move, don't drop).
- `NO_PLUGIN_TEXT` becomes: `No plugin connected. Open PluginOS Bridge in Figma (Plugins > PluginOS Bridge > Run). Not installed? Install it from Figma Community or run npx pluginos install.` Update tests that pin the old string.
- `packages/claude-plugin/README.md`: install, what's inside (skill, `references/operations.md`, `references/new-surfaces.md`), the Figma plugin step, doctor; drop stale pin text.
- Launch kit drafts: `demo-script.md` (20–30 s, two agents on two files, then a revert; shot list with timings and the exact prompts), `case-study.md` (one paragraph Vice Versa can reuse: what was published where and the review steps), `release-notes-1.0.0.md` (GitHub release notes skeleton: highlights by plan — multi-session daemon, safe writes + revert, MCP surface + large files, new surfaces/editors/recipes — then upgrade notes and links; mark Plan 4 items "see CHANGELOG" until Plan 4 merges).
- Verify: `npm test -w packages/mcp-server` passes; `npx prettier --check` on every touched file; every relative link in INSTALL.md resolves to an existing file.

### Task B: README top (after Plan 4 Task 9 is on main)

**Files:** `README.md`.

- Top: one-line value statement; demo clip slot (`<!-- LAUNCH: demo clip -->` + the still image until the clip exists); "Get PluginOS" table (one row per listing: Claude Code, Claude Desktop, Cursor, Figma plugin, npm, MCP Registry; columns Listing, How, Status); 3-step quick start (install from your client's marketplace → install the Figma plugin from Community → ask "what's in my open Figma file?"). Move the current long Quick Start detail into INSTALL.md links; keep "Why PluginOS", operations table and the rest.
- Keep the README rows for `overview` and `screenshot` verbatim (tests read them).
- Verify: `npm run check` exits 0.

### Task C: LinkedIn draft (controller, after B)

- `docs/launch/linkedin-post.md` written with the dimi-linkedin-voice skill; Dimi publishes it himself after the Figma Community approval (spec 5.8).
