# OpenAI (ChatGPT / Codex) plugin eligibility

Read on 2026-12-09.

Verdict: **not eligible** (for an open public submission today).

## Sources
- https://developers.openai.com/plugins/build/plugins.md
- https://developers.openai.com/plugins/deploy/submission.md
- https://developers.openai.com/plugins/deploy/desktop-only.md

## Findings

**Can a public plugin bundle a local stdio MCP server launched with `npx`?**
- Standard public submission covers remote servers only. The submission guide asks for a "stable, public HTTPS URL" for the MCP server, and points local servers to a separate desktop-only path.
- Desktop-only plugins (local stdio) can appear in the directory with a "Desktop only" badge, but the docs state "Local MCP submissions are limited to approved partners." An organization must be allowlisted by an OpenAI representative first.
- The desktop-only page requires the server and its dependencies to be included in the package, and its example runs a bundled `node` path. It does not mention `npx`. A launcher that downloads `pluginos` at runtime does not fit that rule as written.
- Each plugin may connect only one MCP server; lifecycle hooks are not accepted.

**What does submission need?**
- Verified developer identity (organization owner, or member with Apps Management Write).
- ZIP package with a valid manifest, passing automated checks.
- Website, support, privacy policy and terms URLs.
- Five positive and three negative test cases, demo video, release notes, policy attestations.
- Submitted through the plugin submission portal (not done here; no form was filled).

**How do updates reach users?**
- Remote server changes are rescanned daily (or via Rescan); eligible tool updates go live after checks.
- Metadata, asset or skill changes need a new ZIP, which goes through review again.
- No documented path for an `npx`-pinned version bump, since local servers are partner-only.

## Decision
No package written. Revisit if PluginOS becomes an approved partner, or if OpenAI opens desktop-only submissions generally (then bundle the server rather than rely on `npx`).

## README listing table

| Marketplace | Status |
| --- | --- |
| OpenAI (ChatGPT / Codex) | not available: the directory does not accept local servers (local MCP limited to approved partners) |
