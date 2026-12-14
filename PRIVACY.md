# Privacy

PluginOS runs on your computer. It has no accounts, no analytics and no telemetry. The project does not run a server that receives your data.

## Where your data goes

- **Figma file content.** The PluginOS Bridge plugin reads your Figma file and sends it to the PluginOS server over a WebSocket on `localhost` (ports 9500 to 9510). The server passes results to the AI client you run (for example Claude Desktop, Claude Code or Cursor). That client sends them on to its own model provider under that provider's terms. PluginOS does not control that step.
- **Local files.** The server keeps small state files in `~/.pluginos/` on your machine. They hold connection details such as ports and versions, not file content.
- **Package download.** Installing with `npx pluginos` downloads the package from the npm registry. npm sees that download like any other package download.

## Optional comment operations

The comment operations call `api.figma.com` with a Figma personal access token that you provide. The token is stored in Figma plugin client storage (`figma.clientStorage`) on your machine, under the key `pluginos_pat`, with the date you saved it under `pluginos_pat_saved_at` (so the plugin can show it; Figma tokens expire). It is sent only to `api.figma.com`, in the `X-Figma-Token` header. You can remove it with the Remove button under ⚙ Settings > Comments access in the plugin, and you can revoke it in your Figma account settings at any time.

These operations are the only ones that reach a host other than `localhost`. The plugin manifest lists `https://api.figma.com` and `localhost` as its only network domains.

## What is not collected

Names, emails, usage statistics, crash reports, file content and tokens are not collected or sent to the PluginOS project.

## Contact

Questions or reports: [GitHub Issues](https://github.com/LSDimi/PluginOS/issues).

If this policy changes, the change appears in this file's history on GitHub.
