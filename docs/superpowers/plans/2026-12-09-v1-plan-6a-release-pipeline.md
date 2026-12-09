# PluginOS 1.0, Plan 6a: release pipeline and marketplace packaging (implementation plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the next beta through one tag-driven pipeline, packaged and validated for every marketplace. Then marketplace reviews can start while Plans 2–5 are built.

**Architecture:**
- **The tag drives everything.** A `v*` tag runs `release.yml`. It derives prerelease and dist-tag from the tag. It publishes npm with GitHub OIDC trusted publishing and creates the GitHub release with its artifacts. For stable tags only, it also publishes the MCP Registry entry and fast-forwards the `release` branch.
- **One source, thin packages.** Each marketplace package is a thin file in the repo that pins `pluginos@<exact version>`. The lockstep scripts write and check them all.
- **The server serves old plugins an upgrade page.** 0.x bootloaders get an "update the Figma plugin" page instead of a dead end.
- **doctor learns about Cowork plugin copies.**

**Tech Stack:**
- Node ≥ 20, TypeScript strict, Vitest.
- GitHub Actions, using `npm` ≥ 11.5.1 for trusted publishing.
- `mcp-publisher` CLI.
- Claude Code CLI (`claude plugin validate`).

**Spec:** `docs/superpowers/specs/2026-12-09-pluginos-1.0-release-design.md`, mainly 5.1–5.6 and the build-order step 1. The feature spec is `docs/superpowers/specs/2026-12-08-pluginos-v1-design.md`. Read both.

**Branch:** `feat/v1.0-release` off `main`.

## Global Constraints

- **Pins.** Every package pins the exact release version: `pluginos@<version>`. Never `@latest`, `@next` or unpinned. `scripts/bump-lockstep.cjs` writes every pin, and `scripts/check-version-lockstep.cjs` fails CI on any mismatch.
- **Betas.** A tag with a `-` (e.g. `v1.0.0-beta.2`, `v1.0.0-rc.1`) is a prerelease:
  - npm dist-tag `next`;
  - GitHub release marked prerelease;
  - no MCP Registry publish;
  - no `release` branch move.
  Only plain `vX.Y.Z` tags get `latest`.
- **Plugin folders.** No `bin/` directory inside any plugin folder (it blocks Cowork installs).
- **Skill budget.** `packages/claude-plugin/skills/pluginos-figma/SKILL.md` stays under 1150 tokens.
- **No kill advice.** No tool result, hint, doc or error string tells an agent to kill a process.
- **Doctor command in strings.** Keep the current `npx pluginos doctor` text in this plan. The switch to `npx -y pluginos@latest doctor` (spec 5.6) happens in Plan 6b, when `latest` becomes 1.x. Until then, `latest` is 0.8.1, which has no `doctor` command and would start a server.
- **MCP name.** `mcpName` / registry name is exactly `io.github.LSDimi/pluginos`.
- **Figma network reasoning.** The manifest `reasoning` must be exactly: `Connects only to the PluginOS server running on your own computer (localhost). Optional comment operations call api.figma.com with a token you provide. No other network access.`
  - Plan correction to spec 5.3: the spec's line said "no data leaves your machine". That is false for the REST comment ops, so the wording was fixed.
- **Process rules.** Never push to `main`. Commit with the `/commit` skill, with no co-author lines. Never force-push. Pushing a tag or the `release` branch, and anything on npmjs.com or a marketplace, needs Dimi's explicit OK in chat.

## Review Focus

1. A tag whose version differs from `packages/mcp-server/package.json` must fail the workflow before anything is published. Pinned in Task 1.
2. Re-running the workflow for a version already on npm must skip `npm publish`, not fail the whole release. A 409 on re-publish means it is already published. Pinned in Task 1.
3. An old 0.8.x bootloader (probes `/state.json`, then fetches bare `/ui.html`) must get the upgrade page, never the 1.0 UI running against an old `code.js`. Pinned in Task 6.
4. Cowork session folders that are missing, unreadable, or hold a non-PluginOS plugin must not make doctor crash or report anything. Pinned in Task 7.
5. A Cursor deeplink must decode to exactly the pinned command. A stale README link after a version bump must fail lockstep. Pinned in Task 4.

---

### Task 1: Tag-driven release workflow

**Files:**
- Create: `scripts/release-meta.cjs`
- Modify:
  - `.github/workflows/release.yml`
  - `packages/mcp-server/package.json` (scripts `release:patch`, `release:minor`; add `release:prerelease`)
  - `packages/mcp-server/scripts/build-dxt.mjs`
- Test:
  - `packages/mcp-server/src/__tests__/release-meta.test.ts`
  - `packages/mcp-server/src/__tests__/build-dxt.test.ts`

**Interfaces:**
- Produces:
  - `releaseMeta(tag: string, packageVersion: string): { version: string; prerelease: boolean; distTag: "latest" | "next" }`. It throws `Error("tag vX does not match package version Y")` on a mismatch.
  - CLI: `node scripts/release-meta.cjs <tag>` prints `version=…`, `prerelease=…`, `dist_tag=…` lines, suitable for `$GITHUB_OUTPUT`. It exits 1 on a mismatch.
  - Build outputs: `dist/pluginos.mcpb` and `dist/pluginos.dxt`, a byte-identical copy kept so that old 0.x bootloader links to `releases/latest/download/pluginos.dxt` keep working.

- [ ] **Step 1: Write failing tests.** `release-meta.test.ts` (load the `.cjs` file with `createRequire`):
  - `releaseMeta("v1.0.0","1.0.0")` → `{version:"1.0.0",prerelease:false,distTag:"latest"}`.
  - `releaseMeta("v1.0.0-beta.2","1.0.0-beta.2")` → prerelease true, `next`.
  - `releaseMeta("v1.0.0-rc.1","1.0.0-rc.1")` → prerelease true, `next`.
  - `releaseMeta("v1.0.1","1.0.0")` throws `/does not match/`.

  In `build-dxt.test.ts`, add: after the build, `dist/pluginos.mcpb` exists and its bytes equal `dist/pluginos.dxt`.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- release-meta build-dxt`. Expected: FAIL (module missing, no `.mcpb`).
- [ ] **Step 3: Implement `release-meta.cjs`.** Export `releaseMeta` and add a CLI entry that reads the version from `packages/mcp-server/package.json`. In `build-dxt.mjs`, write `pluginos.mcpb` and copy it to `pluginos.dxt`. Keep the manifest as is, since `dxt_version` is still accepted.
- [ ] **Step 4: Rewrite `release.yml`.**

  Trigger, permissions and runtime:
  - Trigger: `v*` tags.
  - `permissions: contents: write, id-token: write`.
  - Node 24, then `npm install -g npm@latest` (trusted publishing needs ≥ 11.5.1).

  Steps, in order:
  1. checkout with `fetch-depth: 0`;
  2. `npm ci`;
  3. `meta` = `node scripts/release-meta.cjs ${{ github.ref_name }} >> "$GITHUB_OUTPUT"`;
  4. `node scripts/check-version-lockstep.cjs`;
  5. the existing build steps and `npm test`;
  6. **publish npm**, if `npm view pluginos@<version> version` prints nothing: `npm publish -w packages/mcp-server --access public --tag <dist_tag>`. No `NODE_AUTH_TOKEN`; OIDC is used;
  7. **GitHub release** via `softprops/action-gh-release@v2` with `prerelease: ${{ steps.meta.outputs.prerelease }}` and `make_latest: ${{ steps.meta.outputs.prerelease == 'false' }}`. Files: `pluginos.mcpb`, `pluginos.dxt`, the bridge zip;
  8. **MCP Registry** (stable only): install `mcp-publisher` from its GitHub release, then `mcp-publisher login github-oidc && mcp-publisher publish` in `packages/mcp-server`;
  9. **release branch** (stable only): `git push origin HEAD:refs/heads/release`. This is a fast-forward; no `--force`. If it is rejected, the job fails loudly.

  Set `prepublishOnly` to `npm run build && npm run build:dxt` (unchanged). Set `release:patch` to `npm version patch`, `release:minor` to `npm version minor` and `release:prerelease` to `npm version prerelease --preid beta`. There is no local `npm publish` any more.
- [ ] **Step 5:** Run `npm test -w packages/mcp-server -- release-meta build-dxt` → PASS. Then run `npx --yes actionlint .github/workflows/release.yml`, or the `rhysd/actionlint` docker image if npx has none. Expected: no errors.
- [ ] **Step 6:** Commit.

### Task 2: MCP Registry entry

**Files:**
- Create: `packages/mcp-server/server.json`
- Modify:
  - `packages/mcp-server/package.json` (add `"mcpName": "io.github.LSDimi/pluginos"`; `files` unchanged, since the registry reads `server.json` from the repo)
  - `scripts/bump-lockstep.cjs`
  - `scripts/check-version-lockstep.cjs`
- Test: `packages/mcp-server/src/__tests__/registry-manifest.test.ts`

**Interfaces:**
- Produces: `server.json` with:
  - `name` = `io.github.LSDimi/pluginos`;
  - `description` ≤ 100 chars;
  - `version`;
  - `repository` { url `https://github.com/LSDimi/PluginOS`, source `github` };
  - `packages[0]` = { `registryType: "npm"`, `identifier: "pluginos"`, `version`, `transport: { type: "stdio" }` };
  - `$schema` = the current schema URL from https://modelcontextprotocol.io/registry/quickstart. Fetch the URL; don't guess.

- [ ] **Step 1: Write the failing test.**
  - `name === pkg.mcpName === "io.github.LSDimi/pluginos"`;
  - `description.length <= 100`;
  - `version === pkg.version`;
  - `packages[0].version === pkg.version`;
  - `packages[0].transport.type === "stdio"`.
- [ ] **Step 2:** Run it → FAIL.
- [ ] **Step 3:** Write `server.json`. The description is `Run Figma from any AI agent: audits, edits and multi-file sessions through one local MCP server.`, or anything ≤ 100 chars that is true. Add `server.json` (`version` and `packages[0].version`) to both lockstep scripts.
- [ ] **Step 4:** Run the test and `node scripts/check-version-lockstep.cjs` → PASS. Then validate the schema if `mcp-publisher` offers an offline validate (`mcp-publisher validate`); otherwise note in the report that the schema check happens at the first stable publish.
- [ ] **Step 5:** Commit.

### Task 3: Pin the CLI's agent configs

**Files:**
- Modify:
  - `packages/mcp-server/src/cli/agents/cursor.ts:16-19`
  - `packages/mcp-server/src/cli/agents/generic.ts:2-9`
  - `packages/mcp-server/src/cli/install.ts`: the `npm install -g pluginos@latest` hint, near line 147
- Test:
  - `packages/mcp-server/src/cli/__tests__/cursor.test.ts`
  - `packages/mcp-server/src/cli/__tests__/generic.test.ts`
  - `packages/mcp-server/src/cli/__tests__/install.test.ts`

**Interfaces:**
- Consumes: `getPackageVersion()` from `src/version.ts`.

- [ ] **Step 1:** Change the tests to expect `["-y", \`pluginos@${getPackageVersion()}\`]` in the Cursor config, and the same spec in the generic snippet and the install hint. Assert that no output contains `@latest`.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- cursor generic install` → FAIL.
- [ ] **Step 3:** Build the entry and snippet from `getPackageVersion()` at call time, not at module load. Tests stub the override env per case.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit.

### Task 4: Cursor plugin and "Add to Cursor" link

**Files:**
- Create:
  - `.cursor-plugin/plugin.json`
  - `.cursor-plugin/mcp.json` (or whatever file name the current Cursor plugin schema uses for MCP servers)
  - `scripts/cursor-deeplink.cjs`
- Modify:
  - `README.md`: add a marker block `<!-- cursor-deeplink:start -->…<!-- cursor-deeplink:end -->` right under the existing Cursor section;
  - `scripts/bump-lockstep.cjs`;
  - `scripts/check-version-lockstep.cjs`.
- Test: `packages/mcp-server/src/__tests__/cursor-package.test.ts`

**Interfaces:**
- Produces:
  - `cursorDeeplink(version: string): string`. It returns `cursor://anysphere.cursor-deeplink/mcp/install?name=pluginos&config=<base64>`, where the base64 decodes to `{"command":"npx","args":["-y","pluginos@<version>"]}`.
  - `node scripts/cursor-deeplink.cjs --write` rewrites the README marker block with a Markdown "Add to Cursor" button linking that URL. Use Cursor's official badge image URL from https://cursor.com/docs/plugins/mcp/install-links; fetch it, don't guess.

- [ ] **Step 1: Fetch the current Cursor plugin docs.**
  - Sources: https://cursor.com/plugins, cursor.com/marketplace/publish, and the docs they link.
  - Write the schema you find (required fields, where skills and MCP servers go, how a skill is referenced) into the task report with URLs.
  - If the docs redirect somewhere unexpected or can't be read, take the schema from a public Cursor plugin repo the docs link to. Say which one in the report.
- [ ] **Step 2: Write the failing test.**
  - The plugin's MCP server config pins `pluginos@${pkg.version}`.
  - The plugin's skill path resolves to `packages/claude-plugin/skills/pluginos-figma`: reference that folder, don't copy it.
  - `cursorDeeplink("1.2.3")` base64-decodes to the exact JSON above.
  - README's marker block contains `cursorDeeplink(pkg.version)`.
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4:** Create the plugin files and the script. In `bump-lockstep.cjs`, set the Cursor pin and run `cursor-deeplink.cjs --write`. In `check-version-lockstep.cjs`, read the Cursor pin and fail if README's deeplink doesn't decode to the current version.
- [ ] **Step 5:** Run the test and the lockstep check → PASS.
- [ ] **Step 6:** Commit.

### Task 5: Claude marketplace follows `release`; validator in CI

**Files:**
- Modify:
  - `.claude-plugin/marketplace.json`
  - `packages/claude-plugin/README.md` (the line saying `.mcp.json` "spawns `npx pluginos`" → "pins `pluginos@<version>`")
  - `.github/workflows/ci.yml` (job `claude-plugin-checks`)
- Test: CI step plus `packages/claude-plugin/__tests__/marketplace.test.ts`

- [ ] **Step 1: Fetch the current marketplace schema.** Source: https://code.claude.com/docs/en/plugins/host-marketplace.md, or the plugin-marketplaces page it links. Find how a plugin entry names a git ref (e.g. a `github`/`git-subdir` source with `ref`). Record it in the report.
- [ ] **Step 2: Write the failing test.**
  - The `pluginos` entry's source resolves to ref `release` and path `packages/claude-plugin`.
  - The marketplace description contains no `figma.com/community/plugin/` URL. The plugin is unpublished, and the link returns to the description in Plan 6b once the Community id exists.
  - `packages/claude-plugin` has no `bin/` directory.
- [ ] **Step 3:** Run `npm test -w packages/claude-plugin` → FAIL.
- [ ] **Step 4:** Update `marketplace.json`. Replace the Community link sentence with: `Requires the PluginOS Bridge plugin in Figma: see https://github.com/LSDimi/PluginOS#get-pluginos`. Keep the rest of the description as is.

  Add these CI steps:
  - `npx -y @anthropic-ai/claude-code plugin validate packages/claude-plugin`;
  - `npx -y @anthropic-ai/claude-code plugin validate .` (the marketplace).

  Run both locally once and paste the output into the report.
- [ ] **Step 5:** Run → PASS.
- [ ] **Step 6:** Commit.

### Task 6: Community-ready Figma manifest and the upgrade page for 0.x plugins

**Files:**
- Create: `packages/mcp-server/src/legacy-upgrade-page.ts`
- Modify:
  - `packages/bridge-plugin/manifest.json`
  - `packages/mcp-server/src/http-server.ts`
  - `packages/bridge-plugin/src/bootloader.html:158`
  - `packages/bridge-plugin/src/discovery.ts`, only if it fetches `/ui.html` too
- Test:
  - `packages/mcp-server/src/__tests__/http-server.test.ts`
  - `packages/bridge-plugin/src/__tests__/manifest.test.ts`
  - `packages/bridge-plugin/src/__tests__/bootloader.test.ts` (create if absent)

**Interfaces:**
- Produces:
  - `LEGACY_UPGRADE_HTML: string` from `legacy-upgrade-page.ts`. It is a self-contained page that:
    - is titled "PluginOS 1.0 needs the updated Figma plugin";
    - says the server on this computer is 1.0 and the Figma plugin is older;
    - links `https://github.com/LSDimi/PluginOS#upgrading-from-0x`;
    - has no scripts beyond one `figma.openExternal`-style postMessage for the link, like `bootloader.html`'s `open-external` message.
  - Routes, plugin port only:
    - `GET /state.json` → 200 `{"legacy":true}`, the old bootloader's probe;
    - `GET /ui.html` or `/ui` **without** `protocol=1` → `LEGACY_UPGRADE_HTML`;
    - `GET /ui.html?protocol=1` → the real UI, as today.
  - The 1.x bootloader fetches `/ui.html?protocol=1`.
  - Accepted cost: a 1.0.0-beta.1 dev import, which fetches bare `/ui.html`, sees the upgrade page and must re-import. Its only user is Dimi.

- [ ] **Step 1: Write failing tests.**
  - `http-server.test.ts`, plugin-port server:
    - `/state.json` → 200, JSON `{legacy:true}`;
    - `/ui.html` → body contains `PluginOS 1.0 needs the updated Figma plugin`;
    - `/ui.html?protocol=1` → body equals `routes.ui()`.
  - Control port: `/state.json` → 404.
  - `manifest.test.ts`:
    - `allowedDomains` contains `ws://localhost:950X` and `http://localhost:950X` for every X in 9500–9510, plus `https://api.figma.com`;
    - no `devAllowedDomains` key;
    - `reasoning` equals the exact string in Global Constraints.
  - `bootloader.test.ts`: the built `bootloader.html` source contains `/ui.html?protocol=1` and no bare `'/ui.html'` fetch.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- http-server` and `npm test -w packages/bridge-plugin -- manifest bootloader` → FAIL.
- [ ] **Step 3:** Implement. `extractPathname` drops the query, so read `protocol` from `new URL(req.url, "http://x").searchParams`. Move the localhost entries into `allowedDomains`.
- [ ] **Step 4:** Run both → PASS. Then `npm run build -w packages/bridge-plugin`, and check that `dist/bootloader.html` contains `?protocol=1`.
- [ ] **Step 5:** Commit.

### Task 7: doctor sees Cowork plugin copies

**Files:**
- Modify: `packages/mcp-server/src/cli/doctor/collect.ts`, plus `index.ts` for the report section
- Test: `packages/mcp-server/src/cli/__tests__/doctor.test.ts`

**Interfaces:**
- Produces:
  - `DoctorReport.coworkPlugins: Array<{ app: string; dir: string; version: string | null; spec: string | null }>`.
  - Scanned path: `<appSupportDir>/<App>/local-agent-mode-sessions/*/*/rpm/plugin_*/`. An entry counts when `.claude-plugin/plugin.json` has `name === "pluginos"`. `spec` is the `pluginos` arg from `.mcp.json` `mcpServers.pluginos.args`.
  - Finding `cowork-plugin:<app>:<dirname>`:
    - severity `warn` when the spec is unpinned (`isUnpinnedNpmSpec`), or when `staleness(version, current)` is non-null (then use its severity);
    - otherwise no finding;
    - `fix` is `{kind:"manual", steps:["In <app>, open Customize > Plugins and remove the uploaded PluginOS plugin.", "Install PluginOS from the plugin directory instead, then run: npx pluginos doctor"]}`;
    - no automatic fix, because the copy is re-synced from the account.
  - Report section `Cowork plugins:`, one line per entry: `<app>  <version>  <spec>`.

- [ ] **Step 1: Write failing tests** with a temp `appSupportDir`:
  - (a) `Claude/local-agent-mode-sessions/a/b/rpm/plugin_x/` with plugin.json `{name:"pluginos",version:"0.8.0"}` and `.mcp.json` args `["-y","pluginos"]` → one `warn` finding with id `cowork-plugin:Claude:plugin_x`, and `coworkPlugins[0].version === "0.8.0"`.
  - (b) The same, with a pinned current version → no finding.
  - (c) A plugin named `other` → ignored.
  - (d) A missing `local-agent-mode-sessions`, an unreadable plugin.json (invalid JSON) or a missing `.mcp.json` → no throw, no finding.
- [ ] **Step 2:** Run `npm test -w packages/mcp-server -- doctor` → FAIL.
- [ ] **Step 3:** Implement `scanCowork(appSupportDir)` alongside `scanDesktop`. Reuse `listDirs`, `readJson`, `isUnpinnedNpmSpec`, `pinnedVersion` and `staleness`.
- [ ] **Step 4:** Run → PASS. Then run the built CLI once on this Mac: `node packages/mcp-server/dist/cli/index.js doctor`. It must list the Claude app's Cowork 0.8.0 copy. Paste the relevant lines into the report, printing only the PluginOS lines.
- [ ] **Step 5:** Commit.

### Task 8: OpenAI eligibility, and a package if eligible

**Files:**
- Create: `docs/superpowers/research/2026-12-09-openai-plugin-eligibility.md`
- If eligible: the plugin manifest at the path the docs name, added to both lockstep scripts and tested like Task 4.

- [ ] **Step 1: Read the current OpenAI plugin docs.** Source: https://developers.openai.com/plugins/build/plugins.md and the pages it links on publishing and MCP servers. Answer, with quotes under 15 words and URLs:
  - Can a public plugin bundle a local stdio MCP server launched with `npx`?
  - What does the submission need?
  - How do updates reach users?
- [ ] **Step 2:** Write the research file with the verdict `eligible` / `not eligible` / `unclear`.
- [ ] **Step 3, if eligible:** Create the manifest pinning `pluginos@<version>` and reusing the skill folder. Add it to lockstep, write a test like Task 4 Step 2, run it → PASS.
- [ ] **Step 3, if not eligible or unclear:** Add a row to the research file's "README listing table" note: `OpenAI (ChatGPT / Codex): not available: the directory does not accept local servers` (or `unclear: submission test pending`). Write no package.
- [ ] **Step 4:** Commit.

### Task 9: Privacy page and listing kit

**Files:**
- Create:
  - `PRIVACY.md`
  - `docs/launch/listings.md` (force-add: `docs/` is gitignored)
- Test: `node scripts/check-skill-budget.cjs` (unchanged skill), and a link check

**Content (exact facts, wording free):**
- `PRIVACY.md`: PluginOS runs locally. There is no telemetry and no account. File contents go only between the Figma plugin and the local server and to the AI client the user runs. The optional comment ops call `api.figma.com` with the user's own token, stored in Figma plugin client storage (confirm the storage location in `bridge-plugin` code before writing it). Contact: GitHub Issues.
- `listings.md`: one section per listing:
  - Anthropic directory;
  - Figma Community;
  - MCP Registry;
  - Cursor;
  - OpenAI (per Task 8);
  - `.mcpb` manual download.

  Each section has:
  - name;
  - one-line and long descriptions (≤ the platform's limits, which Tasks 4, 5 and 8 found);
  - category;
  - icon path (`packages/mcp-server/dxt/icon.png`; check its size against each platform's requirement and list any missing size);
  - screenshot list to capture (what each shows);
  - support URL `https://github.com/LSDimi/PluginOS/issues`;
  - privacy URL `https://github.com/LSDimi/PluginOS/blob/main/PRIVACY.md`;
  - the tracked source (`release` branch / path);
  - a numbered checklist of clicks for Dimi, ending with what to send back (e.g. the Figma Community id).

- [ ] **Step 1:** Write both files. Every URL in them must return 200, except those that only exist after merge (`PRIVACY.md` on main); mark those "live after merge". Check with `curl -s -o /dev/null -w "%{http_code}"` per URL and paste the results into the report.
- [ ] **Step 2:** Commit (`git add -f docs/launch/listings.md`).

### Task 10: Full check, PR, and cut `1.0.0-beta.2`

Needs Dimi at the marked steps; nothing here runs without his OK in chat.

- [ ] **Step 1:** Run `npm run check` and paste the full output into the report. Fix anything red in the task that owns it.
- [ ] **Step 2:** Push `feat/v1.0-release` and open a PR to `main` whose body claims only verified facts.
- [ ] **Step 3 (Dimi, one time):**
  - On npmjs.com → `pluginos` → Settings → Trusted publishing, add GitHub Actions with repo `LSDimi/PluginOS` and workflow `release.yml`.
  - On GitHub, allow Actions to push `release` (no branch protection blocking `github-actions[bot]`).
- [ ] **Step 4 (Dimi OK):** After the PR merges:
  - right after the merge, push `release` at the merge sha: `git push origin <merge-sha>:refs/heads/release` (spec 5.2 pre-launch exception). It pins beta.1, which marketplace users already get;
  - then run `npm run release:prerelease -w packages/mcp-server` on a branch, PR and merge the bump (`1.0.0-beta.2`);
  - **Step 4.5:** Dimi checks the 0.8.1 Figma plugin against the branch build: it shows the upgrade page and its button opens the link;
  - then `git tag v1.0.0-beta.2 <bump-merge-sha> && git push origin v1.0.0-beta.2`;
  - then fast-forward `release` to the bump merge sha: `git push origin <bump-merge-sha>:refs/heads/release`.
- [ ] **Step 5: Verify live state and paste the outputs.**
  - `npm view pluginos dist-tags` → `next: 1.0.0-beta.2`, `latest: 0.8.1`.
  - `gh release view v1.0.0-beta.2 --json isPrerelease,assets` → `isPrerelease: true`, assets `pluginos.mcpb`, `pluginos.dxt` and the bridge zip.
  - `gh release view --json tagName` (latest) is still `v0.8.1`.
  - The workflow log shows the registry and release-branch steps skipped.
  - `git ls-remote origin release` → the bump merge sha.
- [ ] **Step 6:** Hand Dimi `docs/launch/listings.md` for the four submissions. Record the Figma Community id he sends back; Plan 6b uses it.

---

## Left for Plan 6b (after Plans 2–5 and the Figma Community id)

- Put the Community id and URL into `manifest.json`, `marketplace.json`, bootloader, upgrade page, skill and docs (spec 5.3, 5.4).
- Remediation strings move to `npx -y pluginos@latest doctor` when `latest` becomes 1.x (spec 5.6).
- README and INSTALL rewrite, the demo clip and the launch kit (spec 5.7, 5.8).
- Tag `v1.0.0`: the pipeline from Task 1 publishes `latest` and the registry and moves `release`.
