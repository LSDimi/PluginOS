// Replays what an agent must do to answer a page-level question with Figma's
// desktop MCP server, which refuses a page node ("This node type is not
// supported"): get_metadata on the page, then the per-node tool on every
// top-level node. When a call returns a sparse outline (sections, large
// frames), the server says to call again on each child, so the walk does that.
//
// Usage: node scripts/bench/figma-page-walk.mjs <out.json> <pageId> <task-id> <tool> [url]
// <tool>: get_design_context (run with excludeScreenshot: true, the cheaper
// option) or get_motion_context (recursive: true).
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [outPath, pageId, taskId, tool, url = "http://127.0.0.1:3845/mcp"] = process.argv.slice(2);
if (!outPath || !pageId || !taskId || !tool) {
  console.error("usage: figma-page-walk.mjs <out.json> <pageId> <task-id> <tool> [url]");
  process.exit(2);
}
const client = new Client({ name: "pluginos-bench", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));

const calls = [];
const textOf = (res) =>
  (res?.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
async function call(name, args) {
  const start = Date.now();
  let res;
  let error = null;
  try {
    res = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
  } catch (e) {
    error = String(e?.message ?? e);
  }
  const text = textOf(res);
  const images = (res?.content ?? []).filter((c) => c.type === "image").length;
  calls.push({
    tool: name,
    nodeId: args.nodeId ?? null,
    wallMs: Date.now() - start,
    chars: text.length,
    tokensEst: Math.round(text.length / 4),
    images,
    isError: Boolean(res?.isError) || Boolean(error),
    error: error ?? (res?.isError ? text.slice(0, 200) : null),
  });
  return { text, isError: Boolean(res?.isError) || Boolean(error) };
}

// Direct children of the XML root: the root sits at indent 0, children at 2.
const childIds = (xml) => [...xml.matchAll(/^ {2}<[\w-]+ id="([^"]+)"/gm)].map((m) => m[1]);

const args = (nodeId) =>
  tool === "get_motion_context" ? { nodeId, recursive: true } : { nodeId, excludeScreenshot: true };

const started = Date.now();
const page = await call("get_metadata", { nodeId: pageId });
const queue = childIds(page.text);
while (queue.length) {
  const id = queue.shift();
  const r = await call(tool, args(id));
  if (!r.isError && /sparse metadata/i.test(r.text)) queue.unshift(...childIds(r.text));
}
const sum = (k) => calls.reduce((a, c) => a + (c[k] ?? 0), 0);
const result = {
  id: taskId,
  title: `${tool} over every node of page ${pageId}`,
  calls,
  totals: {
    calls: calls.length,
    wallMs: Date.now() - started,
    chars: sum("chars"),
    tokensEst: sum("tokensEst"),
    images: sum("images"),
    errors: calls.filter((c) => c.isError).length,
  },
};
writeFileSync(
  outPath,
  JSON.stringify({ at: new Date().toISOString(), command: url, results: [result] }, null, 2)
);
console.log(
  `${taskId}: ${result.totals.calls} call(s), ${result.totals.wallMs} ms, ~${result.totals.tokensEst} tokens, ${result.totals.errors} error(s)`
);
await client.close();
