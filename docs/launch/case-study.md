# Case study paragraph (for Vice Versa)

Reusable text. Nothing is submitted or live yet. Check each platform and status at the time of publishing.

[DRAFT: valid only after the listings are live; remove platforms that are not]

> Vice Versa built PluginOS, an open-source bridge that lets an AI agent work in Figma through one local MCP server. We are publishing it in several places. <!-- LAUNCH: keep only if live --> The Claude Code marketplace and the Anthropic directory take a plugin bundle from a public GitHub repository; we validate it with the host's checker and answer the data-handling questions: everything runs on the user's computer, there is no account or telemetry, and the only outside call is an optional one to the Figma API with the user's own token. <!-- LAUNCH: keep only if live --> The Cursor marketplace reads the same repository. <!-- LAUNCH: keep only if live --> For Figma Community we first check that a published plugin can still reach the local server, then submit with a security disclosure. <!-- LAUNCH: keep only if live --> The server is also on npm and the MCP Registry. <!-- LAUNCH: keep only if live --> We track a dedicated `release` branch so each review looks at the same code that users install. Where a platform does not accept the package type (OpenAI's directory takes only remote servers), we leave it out.

## Facts to verify before use

- Which listings are live. Source of truth: `docs/launch/listings.md` and the release notes. Remove any listing that is not live, and switch the verbs to the past tense only for steps that happened.
- The validator step names the host's own tool (`claude plugin validate`).
- The "no telemetry" and "optional Figma API call" claims come from PRIVACY.md.
