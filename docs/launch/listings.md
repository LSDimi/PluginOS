# PluginOS listing kit (1.0)

Everything Dimi needs to fill in each marketplace form. Nothing here has been submitted.

## Common values

| Field          | Value                                                                                 |
| -------------- | ------------------------------------------------------------------------------------- |
| Name           | PluginOS                                                                              |
| Support URL    | https://github.com/LSDimi/PluginOS/issues                                             |
| Privacy URL    | https://github.com/LSDimi/PluginOS/blob/main/PRIVACY.md (live)   |
| Repository     | https://github.com/LSDimi/PluginOS (public, MIT)                                      |
| Tracked source | `release` branch (moved to each stable tag by `release.yml`)      |
| Icon           | `packages/mcp-server/dxt/icon.png` (176 x 176 PNG, RGBA)                              |
| Cover art      | `docs/launch/assets/cover-1920x960.png` (1920 x 960 PNG, v1.0 comparison card)         |
| Contact        | GitHub Issues only. No personal email on any listing.                                 |

One-line description (all platforms, 96 characters):

> Run Figma from any AI agent: audits, edits and multi-file sessions through one local MCP server.

Long description (reuse; every claim is in the README):

> PluginOS connects an AI agent to your Figma files through a local MCP server and a companion Figma plugin. The agent uses 6 tools and runs any of 62 tested operations by name, getting back a short summary instead of raw design data: a whole-page audit is one call, with 94% fewer tokens than reading the page through Figma's own MCP server. It audits (design-system compliance, contrast, spacing, motion), edits frames, text and fills in bulk, and works in Figma Design, FigJam, Slides and Buzz. Big edits show a plan first, a version-history checkpoint is saved, and every change can be reverted. Everything runs on your computer. There is no account and no telemetry. Requires the PluginOS Bridge plugin to be open in Figma.

Screenshots to capture (reuse across listings; 1920 x 1080 unless a platform says otherwise):

1. Agent chat running `check_contrast` on a page, with the short result summary visible.
2. The PluginOS Bridge plugin window in Figma showing it is connected.
3. A before/after of an edit made by the agent (text or fills changed on a frame).
4. Two Figma files open at once, with the agent choosing a file via `list_files`.
5. The Setup tab with the optional token field (token value hidden).

---

## 1. Anthropic directory (claude.ai/directory/manage)

Re-checked 2026-12-09 against https://claude.com/docs/plugins/submit.md, https://claude.com/docs/directory/publish.md and https://claude.com/docs/plugins/pre-submission-checklist.md.

- **Submission type:** Plugin bundle. Not "MCP connector": that path is for remote servers, PluginOS is local.
- **Name:** `pluginos`, display name PluginOS.
- **Descriptions:** the portal reads them from `plugin.json` (`description`) and the plugin README. The docs state no character limits. Edit those files in the repo, not in the portal.
- **Category:** none to choose in the portal. `.claude-plugin/marketplace.json` has `design` for the Claude Code marketplace.
- **Tracked source:** repository `LSDimi/PluginOS`, plugin path `packages/claude-plugin`, branch `release`.
- **Icon:** the docs state no icon file or size. `claude plugin validate` warned `ICON_MISSING`. Pre-submission item: optionally add `packages/claude-plugin/.claude-plugin/icon.png` (the 176 x 176 file is the candidate; no required size is documented, so check what the validator message says). The scan holds any binary that is not PNG, JPEG, GIF, WebP or a font.
- **Screenshots:** the portal does not ask for any.
- **Data handling answers:** reads or stores personal data: no (the optional Figma token stays in Figma plugin client storage on the user's machine, see PRIVACY.md). Sends data to other services: only `api.figma.com` for the optional comment operations. Retention: the project keeps nothing. Under 18: not intended.
- **Requirements to meet first:**
  - Paid plan: Pro, Max, Ultra, Team or Enterprise.
  - GitHub account connected on claude.ai with push access to the repo.
  - Repo public before going live (it is public).
  - README of at least 40 words outside code blocks in the plugin folder, and a license (`plugin.json` has `"license": "MIT"`).
  - `.mcp.json` pins `pluginos@<exact version>` (it does). The scan still holds a pinned `npx` launcher for a reviewer, so expect manual review of the first version.
  - `claude plugin validate packages/claude-plugin` passes (icon warning only).
- **Checklist for Dimi:**
  1. Confirm the `release` branch exists on GitHub and `packages/claude-plugin` on it passes `claude plugin validate`.
  2. Decide on the icon item above; add it on `release` if wanted.
  3. Open https://claude.ai/directory/manage, Submit new, Plugin bundle.
  4. Repository `LSDimi/PluginOS`, Plugin path `packages/claude-plugin`, Branch `release`. Select Validate; fix any Blocks finding and Re-validate.
  5. Check the Listing details step against the descriptions above.
  6. Data handling step: answer as above.
  7. Compliance step: check the contact email is one you read (entered in the portal only), tick the four acknowledgements.
  8. Review and submit: keep GitHub push webhook, then Submit for review.
  9. Send back: the submission status from the portal, and the title of any "held for a reviewer" finding.
- **Note:** the directory no longer accepts desktop extensions (`.mcpb`); see section 6.

## 2. Figma Community (Figma desktop app)

Source: https://help.figma.com/hc/en-us/articles/360042293394-Publish-plugins-to-the-Figma-Community (fetched 2026-12-09). The plugin has never been published.

- **Name:** PluginOS Bridge (matches `manifest.json`).
- **Tagline** (the article states no limit): Connect Figma to your AI agent through a local MCP server.
- **Description:** the long description above, plus: "Open this plugin in Figma before your first agent call. It reconnects on its own after that. Install the PluginOS server first: see https://github.com/LSDimi/PluginOS#readme".
- **Category:** Software development (the article names it and Design tools as examples).
- **Icon:** 128 x 128 recommended: `docs/launch/assets/icon-128.png` (native 128 x 128 crop of the Figma export, 2026-12-14).
- **Thumbnail:** 1920 x 1080 recommended: `docs/launch/assets/figma-community-thumbnail-1920x1080.png` (2026-12-14).
- **Screenshots:** up to 9 images or videos. Use the list above.
- **Support contact:** https://github.com/LSDimi/PluginOS/issues
- **Security disclosure form:** optional, Figma reviews it (up to two weeks). Network access: only `localhost` and `api.figma.com` (as in `manifest.json`). Token is kept in client storage. Nothing is sent to the project.
- **Manifest:** `packages/bridge-plugin/manifest.json` (id `1626608701431483287` is the local dev id; Figma assigns the Community id on first publish).
- **Tracked source:** `release` branch, build of `packages/bridge-plugin`.
- **Checklist for Dimi:**
  1. On the `release` branch run `npm install && npm run build:shared && npm run build -w packages/bridge-plugin`.
  2. In the Figma desktop app: Plugins, Development, Import plugin from manifest, pick `packages/bridge-plugin/manifest.json`. Run it once and check it connects.
  3. Verify a published build reaches localhost: publish privately/unlisted (or Figma's test path), open it with the PluginOS server running, confirm it connects. If Figma refuses localhost in a published plugin, stop and report: the install story changes.
  4. Right-click the plugin under Development, Publish.
  5. Fill name, tagline, description, category and support contact from above.
  6. Upload the 128 x 128 icon, the 1920 x 1080 thumbnail and the screenshots.
  7. Fill the optional security disclosure form from the notes above.
  8. Submit for review.
  9. Send back: the Community plugin id and URL (https://www.figma.com/community/plugin/<id>), plus any review feedback.

## 3. MCP Registry (no manual submission)

- **Name:** `io.github.LSDimi/pluginos` (`packages/mcp-server/server.json`).
- **Description:** the one-line description above (it is the `server.json` text).
- **Category, icon, screenshots:** none in the registry schema used here.
- **Published by:** the release workflow (`mcp-publisher login github-oidc`, then `mcp-publisher publish`) on a stable `v1.0.0` tag.
- **Checks after v1.0.0 (no form):**
  1. The release workflow's publish step passed.
  2. `curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=pluginos"` lists `io.github.LSDimi/pluginos` at `1.0.0`.
  3. npm has `pluginos@1.0.0` and it matches `server.json`.
  4. Send back: nothing if all pass; otherwise the failing step's log.

## 4. Cursor (https://cursor.com/marketplace/publish)

Schema source: https://github.com/cursor/plugins (Cursor's docs redirect to another host, so they were not used). Manifest: `.cursor-plugin/plugin.json`.

- **Name:** pluginos, display name PluginOS.
- **Description:** "Token-efficient Figma automation via MCP. Bridges your agent to Figma without burning tokens on raw node dumps." The schema sets no length limit.
- **Category:** `plugin.json` has `developer-tools`. Checked 2026-12-09: in the Cursor plugin schema `category` is a plain string with no allowed list, and no plugin in the `cursor/plugins` marketplace.json uses a category. The schema will not reject the value. Whether the publish form offers a category list is unknown: look at the form.
- **Icon:** the schema has no icon field. Use `dxt/icon.png` if the form asks for one.
- **Screenshots:** none documented. Use the list above if the form asks.
- **Tracked source:** `release` branch, plugin root is the repo root (`.cursor-plugin/` at root; skills come from `packages/claude-plugin/skills/`).
- **Add to Cursor link:** already in the README, pinned to the current version by `scripts/bump-lockstep.cjs`.
- **Checklist for Dimi:**
  1. Confirm `release` has `.cursor-plugin/plugin.json` and `.cursor-plugin/mcp.json` pinning the same version as npm.
  2. Open https://cursor.com/marketplace/publish and sign in.
  3. Enter the repo URL `https://github.com/LSDimi/PluginOS` and branch `release` if asked.
  4. Fill name, description, category (see note), support and privacy URLs if asked.
  5. Submit.
  6. Send back: the form's required fields, its category list (if any), and the confirmation or listing URL.

## 5. OpenAI (ChatGPT / Codex): not available

Source: `docs/superpowers/research/2026-12-09-openai-plugin-eligibility.md` (read 2026-12-09).

- **Status:** not eligible. The standard public path takes remote HTTPS MCP servers only. Local stdio servers go through a desktop-only path, and the docs say "Local MCP submissions are limited to approved partners". No submission steps.
- **What an allowlist request would need:**
  - An OpenAI representative approving the organization as a partner.
  - Verified developer identity (organization owner, or a member with Apps Management Write).
  - A ZIP with a valid manifest that passes the automated checks, with the server and its dependencies bundled. The desktop-only page shows a bundled `node` path and does not mention `npx`, so PluginOS would have to ship the server inside the package.
  - Website, support, privacy policy and terms URLs. Support and privacy exist (above); a terms URL does not.
  - Five positive and three negative test cases, a demo video, release notes and policy attestations.
  - One MCP server per plugin; no lifecycle hooks.
- **Revisit if:** OpenAI opens desktop-only submissions generally, or PluginOS becomes an approved partner.
- **Checklist for Dimi:** none required. Optional: ask an OpenAI contact about the allowlist and send back the answer.

## 6. `.mcpb` manual download

- **Not a directory listing.** Anthropic's directory no longer accepts desktop extensions (`.mcpb`), per https://claude.com/docs/directory/publish.md (2026-12-09). The file is a manual download from GitHub Releases for Claude Desktop.
- **Files:** `pluginos.mcpb` and `pluginos.dxt`, built by `npm run build:dxt -w packages/mcp-server` and attached by the release workflow.
- **Manifest:** `packages/mcp-server/dxt/manifest.json`. Short description in it: "Let your AI agent audit, fix and build in Figma through 62 tested operations, with short answers instead of raw design data." The 62 matches the real operation count (checked 2026-12-12, Plan 4 integration); recheck if operations are added before 1.0.0.
- **Support:** https://github.com/LSDimi/pluginos/issues (the manifest uses the lowercase repo name; GitHub redirects it).
- **Icon:** `packages/mcp-server/dxt/icon.png` (176 x 176). No platform requirement to check.
- **Source:** GitHub Release assets of the `v1.0.0` tag.
- **Checklist for Dimi (after v1.0.0):**
  1. Open the GitHub Release for `v1.0.0` and check `pluginos.mcpb` and `pluginos.dxt` are both attached.
  2. Download `pluginos.dxt`, double-click it and check Claude Desktop shows PluginOS with its icon.
  3. Open `https://github.com/LSDimi/pluginos/releases/latest/download/pluginos.dxt` (the README link) and check it downloads.
  4. Send back: any install error text.

---

## Pre-submission items

1. ~~Create the `release` branch at the beta that goes to review.~~ Done: it exists and follows each release.
2. Merge `PRIVACY.md` to main so the privacy URL resolves.
3. Claude plugin icon (`ICON_MISSING` warning): optional, no documented size.
4. Figma assets: 128 x 128 icon and 1920 x 1080 thumbnail done (`docs/launch/assets/`); screenshots still to capture.
5. Cursor: category list in the publish form, if any.
6. ~~Check the "29 operations" claim in `packages/mcp-server/dxt/manifest.json`.~~ Done 2026-12-12: now 62, the real count.
