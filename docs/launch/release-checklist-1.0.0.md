# PluginOS 1.0.0 release check list

For Dimi. Stable 1.0.0 is your call: nothing below the "Your go" line runs without you. Tick each box with the evidence next to it.

## Before the tag (prepared by Claude, check the evidence)

- [x] Plan 4 merged to main (new surfaces, editors, recipes); beta.5 on npm `next`; smoke test on "PluginOS smoke" passed. Evidence: #85 merged; beta.6 is now on `next` with the live-suite fixes (#89).
- [x] Plan 6b merged (INSTALL, plugin README, first-run hint, README top, launch drafts). Evidence: #86 merged. The README was rewritten for launch afterwards (details moved to `REFERENCE.md`).
- [x] `npm run check` on main exits 0 (paste the summary lines). Evidence (2026-12-15, release branch a455630): exit 0; tests 817 bridge-plugin, 24 claude-plugin, 739 mcp-server, 88 shared; lint 0 errors.
- [x] CI green on the release PR (Node 20/22/24, sync-ops drift, skill budget, version lockstep). Evidence: #104 all checks passed; release.yml run 49491900844 succeeded.
- [x] CHANGELOG: `## Unreleased` becomes `## 1.0.0 — <date>`, with every beta's bullets rolled up. Evidence: `## 1.0.0 — 2026-12-15` rolls up beta.1 to beta.12.
- [ ] Release notes (`docs/launch/release-notes-1.0.0.md`): the Plan 4 section is filled from CHANGELOG and every claim is checked against it.
- [ ] Counts are the same everywhere: README, `dxt/manifest.json` description, `docs/launch/listings.md`, release notes, LinkedIn draft `[N]`.
- [ ] `npx pluginos doctor` on a clean machine profile reports no stale pins and no legacy servers.
- [ ] `/visual-verify` on the README and the plugin panel (light and dark): links return 200, nothing overflows.
- [x] **Onboarding gate (Dimi, 2026-12-13).** Assume the Figma Community listing may be rejected, so installing by hand must be quick: the bridge plugin plus the MCP config in a few clicks or one command, a short guide with screenshots, and `doctor` to confirm it works. Test it end to end on a clean machine or user account, timed, before the tag. Evidence: Asu's test of beta.12 (2026-12-15); her one blocker (could not find manifest.json) is fixed by `pluginos-claude-desktop.zip` (#109).
- [x] Dependabot alert #96 (`css-what`, moderate): build-time only (via `html-webpack-plugin`), not shipped to users. Bump or dismiss with that reason. Evidence (2026-12-15): no open Dependabot alerts.
- [x] Release the panel's pill-contrast fix (#91, on main, unreleased): it ships with the next beta or with 1.0.0. Evidence: in 1.0.0.
- [ ] Live suite (`docs/testing/live-suite.md`) re-run on the release build: no fails, issues 1–4 fixed or deferred with a reason.
- [ ] Benchmarks (`docs/testing/benchmarks.md`) re-run on the release build; official Figma MCP column filled in. Figma MCP column done (#92, 2026-12-14); the PluginOS re-run on the release build is still open.

## Your go (Dimi)

- [ ] Version bump PR: `npm version 1.0.0 -w packages/mcp-server` + `node scripts/bump-lockstep.cjs`; merge.
- [ ] Push tag `v1.0.0` on main. `release.yml` publishes npm `latest`, the GitHub release (with `pluginos.dxt` and the bridge zip), the MCP Registry, and moves the `release` branch.
- [ ] Check live: `npm view pluginos dist-tags`, the GitHub release assets, the MCP Registry entry, `release` branch at the tag.
- [ ] Claude marketplace and Cursor follow the `release` branch: install fresh from each and run `get_status`.

## Listings (forms in `docs/launch/listings.md`)

- [ ] Anthropic directory submission.
- [ ] Figma Community: publish PluginOS Bridge (icon 128 x 128, thumbnail 1920 x 1080, screenshots). Wait for approval.
- [ ] Cursor marketplace submission.
- [ ] After approval: replace every `<!-- LAUNCH: ... -->` placeholder (INSTALL, plugin README, release notes, case study) with live links, and drop the lines for listings that are not live.

## Launch

- [ ] Record the demo from `docs/launch/demo-script.md` on "PluginOS smoke".
- [ ] Publish the case study.
- [ ] LinkedIn post (`docs/launch/linkedin-post.md`): confirm the `[CHECK]` claim, fill `[N]`, post after the Figma Community approval, links in the first comment.

## After

- [ ] Clean up Plan 3 and Plan 4 agent worktrees and SDD workspaces (only with your OK).
- [ ] Parked minors from the Plan 4 ledger go into GitHub issues for 1.0.1.
