// PluginOS benchmark harness: runs a task list through a real MCP client
// (stdio, like Claude/Cursor do) and records, per call, wall time, plugin
// time and the size of what the agent receives.
//
// Usage: node scripts/bench/run-bench.mjs <tasks.json> <out.json> [command... | http(s)://url]
// Default command: npx -y pluginos@next. A URL connects over Streamable HTTP
// instead (e.g. Figma's desktop MCP server at http://127.0.0.1:3845/mcp).
// Token estimate: characters / 4 (state it as an estimate when quoting); a PNG
// is estimated at width x height / 750 tokens, as Claude counts images.
import { readFileSync, writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [tasksPath, outPath, ...cmd] = process.argv.slice(2);
if (!tasksPath || !outPath) {
  console.error("usage: run-bench.mjs <tasks.json> <out.json> [command...]");
  process.exit(2);
}
const command = cmd.length ? cmd : ["npx", "-y", "pluginos@next"];
// REAL_FILE in a task file is replaced by $BENCH_REAL_FILE (keeps private file names out of the repo).
const tasks = JSON.parse(
  readFileSync(tasksPath, "utf8").replaceAll(
    "REAL_FILE",
    process.env.BENCH_REAL_FILE ?? "REAL_FILE"
  )
);

const transport = /^https?:\/\//.test(command[0])
  ? new StreamableHTTPClientTransport(new URL(command[0]))
  : new StdioClientTransport({ command: command[0], args: command.slice(1), stderr: "ignore" });
const client = new Client({ name: "pluginos-bench", version: "1.0.0" });
const t0 = Date.now();
await client.connect(transport);
const connectMs = Date.now() - t0;
const instructions = client.getInstructions?.() ?? "";
const tools = await client.listTools();
const toolsChars = JSON.stringify(tools.tools).length;

const size = (res) => {
  // What reaches the model: text content plus structured content; images counted separately.
  let text = 0;
  let images = 0;
  let imageBytes = 0;
  let imageTokens = 0;
  const sizes = [];
  for (const c of res.content ?? []) {
    if (c.type === "text") text += c.text.length;
    if (c.type === "image") {
      images += 1;
      imageBytes += Math.round((c.data?.length ?? 0) * 0.75);
      // PNG header: width and height are big-endian at bytes 16 and 20.
      const head = Buffer.from((c.data ?? "").slice(0, 44), "base64");
      if (head.length >= 24 && head.toString("ascii", 1, 4) === "PNG") {
        const w = head.readUInt32BE(16);
        const h = head.readUInt32BE(20);
        imageTokens += Math.round((w * h) / 750);
        sizes.push(`${w}x${h}`);
      }
    }
  }
  return { text, images, imageBytes, imageTokens, sizes };
};

const results = [];
for (const task of tasks) {
  const calls = [];
  for (const step of task.calls) {
    const start = Date.now();
    let res;
    let error = null;
    try {
      res = await client.callTool({ name: step.tool, arguments: step.args ?? {} }, undefined, {
        timeout: 120000,
      });
    } catch (e) {
      error = String(e?.message ?? e);
    }
    const wallMs = Date.now() - start;
    const s = res ? size(res) : { text: 0, images: 0, imageBytes: 0, imageTokens: 0, sizes: [] };
    let pluginMs = null;
    let parsed = null;
    try {
      parsed = JSON.parse(res?.content?.find((c) => c.type === "text")?.text ?? "null");
      pluginMs = parsed?._duration_ms ?? parsed?.durationMs ?? null;
    } catch {
      /* not JSON */
    }
    calls.push({
      tool: step.tool,
      op: step.args?.name ?? null,
      wallMs,
      pluginMs,
      chars: s.text,
      tokensEst: Math.round(s.text / 4),
      images: s.images,
      imageBytes: s.imageBytes,
      imageTokensEst: s.imageTokens,
      imageSizes: s.sizes,
      isError: Boolean(res?.isError) || Boolean(error) || Boolean(parsed?.error),
      error:
        error ??
        (parsed?.error
          ? String(parsed.error)
          : res?.isError
            ? (res.content?.find((c) => c.type === "text")?.text ?? "").slice(0, 200)
            : null),
    });
  }
  const sum = (k) => calls.reduce((a, c) => a + (c[k] ?? 0), 0);
  results.push({
    id: task.id,
    title: task.title,
    file: task.file ?? null,
    calls,
    totals: {
      calls: calls.length,
      wallMs: sum("wallMs"),
      chars: sum("chars"),
      tokensEst: sum("tokensEst"),
      images: sum("images"),
      imageTokensEst: sum("imageTokensEst"),
    },
  });
  console.log(
    `${task.id}: ${calls.length} call(s), ${sum("wallMs")} ms, ~${sum("tokensEst")} tokens` +
      (calls.some((c) => c.isError) ? "  [error in a call]" : "")
  );
}

writeFileSync(
  outPath,
  JSON.stringify(
    {
      at: new Date().toISOString(),
      command: command.join(" "),
      connectMs,
      fixedCost: {
        instructionsChars: instructions.length,
        toolsChars,
        tokensEst: Math.round((instructions.length + toolsChars) / 4),
        tools: tools.tools.length,
      },
      results,
    },
    null,
    2
  )
);
await client.close();
