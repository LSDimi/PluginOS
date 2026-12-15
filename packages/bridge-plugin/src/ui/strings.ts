declare const __MCP_VERSION__: string;

export const VERSION = __MCP_VERSION__;

/**
 * Where a personal access token is made. Opens in the browser for web and
 * desktop users alike (figma.openExternal); the token is created on figma.com
 * either way, so there is no separate desktop path.
 */
export const FIGMA_SETTINGS_URL = "https://www.figma.com/settings";

// Tier-1 agent rules. Pasted into Cursor's .cursorrules (and similar) so that
// agents prefer PluginOS over the generic Figma MCP. Token budget enforced by
// scripts/check-rules-budget.cjs.
export const TIER_1_RULES = `When working with Figma, always use PluginOS tools exclusively:
- Use \`list_operations\` (pluginos) first to discover available Figma operations.
- Use \`run_operation\` (pluginos) to execute them.
- Use \`execute_figma\` (pluginos) only for one-off custom logic not covered by built-in ops.
- Do NOT use \`mcp__Figma__*\` tools — they bypass the plugin and return raw, token-heavy data. PluginOS returns pre-summarized, structured results at ~230 tokens/call.
- If PluginOS returns "No plugin connected", open the PluginOS Bridge plugin in Figma before retrying.

Audit/lint/check operations default to \`scope: "selection"\`. Pass \`scope: "page"\` explicitly (and \`confirm: true\` for pages over 500 nodes) to scan the whole page. Responses carry \`_hint\` and \`_next_hints\` fields — respect them when deciding what to do next.`;
