# @pluginos/claude-plugin

Claude Code plugin that bundles the PluginOS MCP server registration and the `pluginos-figma` skill.

## Install

Paste both commands into Claude Code:

```
/plugin marketplace add LSDimi/pluginos
/plugin install pluginos
```

Then install the Figma side. PluginOS Bridge from Figma Community: Coming with 1.0. <!-- LAUNCH: replace with the live link -->

Until it is live, run `npx pluginos install`, then in Figma choose **Plugins > Development > Import plugin from manifest...** and pick `~/.pluginos/bridge/manifest.json`. Open the plugin in the file you want the agent to use.

Finally ask Claude: "What's in my open Figma file?"

Claude.ai on the web cannot reach local MCP servers. Use Claude Code or Claude Desktop.

## What's inside

- `.claude-plugin/plugin.json`: plugin manifest.
- `.mcp.json`: MCP server registration. It pins `pluginos@<version>`, the same version as this plugin.
- `skills/pluginos-figma/SKILL.md`: the skill that teaches Claude to use PluginOS efficiently.
- `skills/pluginos-figma/references/operations.md`: operations reference, generated from the bridge plugin registry (`npm run sync-ops -w packages/claude-plugin`).
- `skills/pluginos-figma/references/new-surfaces.md`: reference for the extra editors and surfaces. <!-- LAUNCH: confirm this file exists once Plan 4 merges, or drop this line -->

## Troubleshooting

Run `npx pluginos doctor`. It finds stale pins, old extensions and legacy servers, and `npx pluginos doctor --fix` repairs them after a y/n prompt per item. More in [INSTALL.md](../../INSTALL.md).

## Version

Versions are in lockstep with the `pluginos` npm package. See [CHANGELOG.md](../../CHANGELOG.md) for what changed.
