import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileInfo, IPluginBridge } from "@pluginos/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createPluginOSServer } from "../../server.js";
import { SessionRegistry } from "../../sessions/session-registry.js";
import { wrapScript } from "../../prelude/index.js";
import { recipesDir } from "../store.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pluginos-recipes-tool-"));
  vi.stubEnv("PLUGINOS_STATE_DIR", dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const FILE: FileInfo = {
  fileId: "f1",
  fileName: "File",
  currentPage: "Page 1",
  editorType: "figma",
  background: false,
  stale: false,
  lastUserActivityAt: 0,
  targetedBy: [],
  features: ["safe-writes", "progress"],
};

const PRELUDE_LEN = wrapScript("").wrapped.length;

type Sent = { msg: any; kind?: string; timeout: number };

function mockBridge(files: FileInfo[], listReply?: Record<string, unknown>) {
  const sent: Sent[] = [];
  const b: IPluginBridge = {
    sendAndWait: vi.fn(async (msg: any, timeout: number, _fileId?: string, kind?: string) => {
      if (files.length === 0) throw new Error("No plugin connected");
      sent.push({ msg, kind, timeout });
      if (msg.operation === "__list_operations") {
        return { id: msg.id, type: "result", success: true, result: listReply ?? {} };
      }
      return { id: msg.id, type: "result", success: true, result: { ran: true } };
    }) as unknown as IPluginBridge["sendAndWait"],
    getStatus: vi.fn<IPluginBridge["getStatus"]>().mockReturnValue({
      connected: files.length > 0,
      fileId: files[0]?.fileId ?? null,
      fileName: files[0]?.fileName ?? null,
      currentPage: null,
      port: 9890,
      connectedFiles: files.length,
      rest: "not_configured",
    } as never),
    listFiles: vi.fn<IPluginBridge["listFiles"]>().mockReturnValue(files),
    isConnected: vi.fn<IPluginBridge["isConnected"]>().mockReturnValue(files.length > 0),
  };
  return { bridge: b, sent };
}

async function connect(bridge: IPluginBridge) {
  const registry = new SessionRegistry();
  const server = createPluginOSServer(bridge, registry.create("Test client"), registry, {
    targetWaitMs: 50,
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: "t", version: "1" });
  await client.connect(c);
  return client;
}

async function run(client: Client, name: string, params: Record<string, unknown> = {}) {
  return (await client.callTool({ name: "run_operation", arguments: { name, params } })) as any;
}

const SAVE = {
  name: "count_frames",
  description: "Count frames",
  kind: "read",
  code: "return params.n * 2;",
};

describe("recipes through run_operation", () => {
  it("save_recipe needs no connected file and never reaches the plugin", async () => {
    const { bridge, sent } = mockBridge([]);
    const client = await connect(bridge);
    const res = await run(client, "save_recipe", SAVE);
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ saved: "count_frames", kind: "read" });
    expect(sent).toHaveLength(0);
    expect(readdirSync(recipesDir()).sort()).toEqual(["count_frames.js", "count_frames.json"]);
    const list = await run(client, "list_recipes");
    expect(list.structuredContent.recipes.map((r: any) => r.name)).toEqual(["count_frames"]);
  });

  it("save_recipe reports validation errors with a leading code", async () => {
    const { bridge } = mockBridge([]);
    const client = await connect(bridge);
    const taken = await run(client, "save_recipe", { ...SAVE, name: "lint_styles" });
    expect(taken.structuredContent).toMatchObject({ error: "name_taken" });
    const bad = await run(client, "save_recipe", { ...SAVE, name: "../x" });
    expect(bad.structuredContent).toMatchObject({ error: "invalid_name" });
    const noCode = await run(client, "save_recipe", { name: "abc", description: "d" });
    expect(noCode.structuredContent).toMatchObject({ error: "invalid_param", param: "code" });
  });

  it("runs a saved read recipe as a readOnly execute with params as JSON", async () => {
    const { bridge, sent } = mockBridge([FILE]);
    const client = await connect(bridge);
    await run(client, "save_recipe", { ...SAVE, timeout_ms: 10 });
    const res = await run(client, "count_frames", { n: 2 });
    expect(res.isError).toBeFalsy();
    expect(sent).toHaveLength(1);
    const { msg, kind } = sent[0];
    expect(msg.type).toBe("execute");
    expect(msg.readOnly).toBe(true);
    expect(kind).toBe("read");
    expect(msg.timeout).toBe(1000);
    const user = msg.code.slice(PRELUDE_LEN);
    expect(user.startsWith('var params = {"n":2};')).toBe(true);
    expect(user).toContain(SAVE.code);
    expect(res.structuredContent).toMatchObject({ result: { ran: true }, recipe: "count_frames" });
  });

  it("injects hostile params values as JSON data, never as code", async () => {
    const { bridge, sent } = mockBridge([FILE]);
    const client = await connect(bridge);
    await run(client, "save_recipe", SAVE);
    const evil = '"; alert(1); //';
    await run(client, "count_frames", { s: evil });
    const user: string = sent[0].msg.code.slice(PRELUDE_LEN);
    const firstLine = user.split("\n")[0];
    expect(firstLine).toBe("var params = " + JSON.stringify({ s: evil }) + ";");
    const params = new Function(firstLine + " return params;")();
    expect(params).toEqual({ s: evil });
  });

  it("runs a write recipe as a write (queue, not readOnly) with the default 30 s timeout", async () => {
    const { bridge, sent } = mockBridge([FILE]);
    const client = await connect(bridge);
    await run(client, "save_recipe", { ...SAVE, name: "tidy_names", kind: "write" });
    await run(client, "tidy_names");
    expect(sent[0].msg.readOnly).toBe(false);
    expect(sent[0].kind).toBe("write");
    expect(sent[0].msg.timeout).toBe(30000);
    expect(sent[0].msg.code.slice(PRELUDE_LEN).startsWith("var params = {};")).toBe(true);
  });

  it("a built-in op name wins over a recipe file of the same name", async () => {
    mkdirSync(recipesDir(), { recursive: true });
    writeFileSync(join(recipesDir(), "lint_styles.js"), "return 1;");
    writeFileSync(
      join(recipesDir(), "lint_styles.json"),
      JSON.stringify({ name: "lint_styles", description: "x", kind: "read", savedBy: "x" })
    );
    const { bridge, sent } = mockBridge([FILE]);
    const client = await connect(bridge);
    await run(client, "lint_styles");
    expect(sent[0].msg.type).toBe("run_operation");
    expect(sent[0].msg.operation).toBe("lint_styles");
  });

  it("delete_recipe removes both files", async () => {
    const { bridge } = mockBridge([]);
    const client = await connect(bridge);
    await run(client, "save_recipe", SAVE);
    const res = await run(client, "delete_recipe", { name: "count_frames" });
    expect(res.structuredContent).toMatchObject({ deleted: "count_frames" });
    expect(readdirSync(recipesDir())).toEqual([]);
    const again = await run(client, "delete_recipe", { name: "count_frames" });
    expect(again.structuredContent).toMatchObject({ error: "not_found" });
  });
});

describe("recipe validation and run details", () => {
  it("whitespace-only code is invalid_param naming code", async () => {
    const { bridge } = mockBridge([]);
    const client = await connect(bridge);
    const res = await run(client, "save_recipe", { ...SAVE, code: "   \n\t " });
    expect(res.structuredContent).toMatchObject({ error: "invalid_param", param: "code" });
    expect(typeof res.structuredContent._hint).toBe("string");
  });

  it("rejects a description over 300 chars and a params_schema over 4096 chars", async () => {
    const { bridge } = mockBridge([]);
    const client = await connect(bridge);
    const d = await run(client, "save_recipe", { ...SAVE, description: "d".repeat(301) });
    expect(d.structuredContent).toMatchObject({ error: "invalid_param", param: "description" });
    expect(typeof d.structuredContent._hint).toBe("string");
    const p = await run(client, "save_recipe", { ...SAVE, params_schema: "p".repeat(4097) });
    expect(p.structuredContent).toMatchObject({ error: "invalid_param", param: "params_schema" });
    const ok = await run(client, "save_recipe", {
      ...SAVE,
      description: "d".repeat(300),
      params_schema: "p".repeat(4096),
    });
    expect(ok.structuredContent).toMatchObject({ saved: "count_frames" });
  });

  it("a failed write is save_failed with a _hint", async () => {
    mkdirSync(join(dir, "v1"), { recursive: true });
    writeFileSync(join(dir, "v1", "recipes"), "not a dir");
    const { bridge } = mockBridge([]);
    const client = await connect(bridge);
    const res = await run(client, "save_recipe", SAVE);
    expect(res.structuredContent).toMatchObject({ error: "save_failed" });
    expect(typeof res.structuredContent._hint).toBe("string");
  });

  it("lints only the recipe code, never the params line", async () => {
    const { bridge } = mockBridge([FILE]);
    const client = await connect(bridge);
    await run(client, "save_recipe", SAVE);
    const res = await run(client, "count_frames", { s: "figma.notify(" });
    expect(res.structuredContent.lint).toEqual([]);
  });

  it("a param holding U+2028 survives into params", async () => {
    const { bridge, sent } = mockBridge([FILE]);
    const client = await connect(bridge);
    await run(client, "save_recipe", SAVE);
    const value = "a b c";
    await run(client, "count_frames", { s: value });
    const firstLine: string = sent[0].msg.code.slice(PRELUDE_LEN).split("\n")[0];
    expect(firstLine).not.toContain(" ");
    expect(firstLine).not.toContain(" ");
    expect(firstLine).toContain("\\u2028");
    const params = new Function(firstLine + " return params;")();
    expect(params).toEqual({ s: value });
  });

  it("list_recipes caps at 200 entries and keeps the total", async () => {
    const { bridge } = mockBridge([]);
    const client = await connect(bridge);
    for (let i = 0; i < 201; i++) {
      await run(client, "save_recipe", { ...SAVE, name: `r_${String(i).padStart(3, "0")}` });
    }
    const res = await run(client, "list_recipes");
    expect(res.structuredContent.recipes).toHaveLength(200);
    expect(res.structuredContent.total).toBe(201);
    const custom = (await client.callTool({
      name: "list_operations",
      arguments: { category: "custom" },
    })) as any;
    const recipes = custom.structuredContent.operations.filter((o: any) => o.recipe === true);
    expect(recipes).toHaveLength(200);
    expect(custom.structuredContent.total).toBe(204);
  });
});

describe("recipes in list_operations", () => {
  async function list(client: Client, category?: string) {
    return (await client.callTool({
      name: "list_operations",
      arguments: category ? { category } : {},
    })) as any;
  }

  const SERVER_NAMES = ["save_recipe", "list_recipes", "delete_recipe"];

  it("category custom lists the recipe ops and the recipe with recipe: true", async () => {
    const { bridge } = mockBridge([FILE], {
      error: "unknown_category",
      available: ["lint", "all"],
    });
    const client = await connect(bridge);
    await run(client, "save_recipe", { ...SAVE, params_schema: '{"n":"number"}' });
    const res = await list(client, "custom");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.total).toBe(4);
    expect(res.structuredContent.error).toBeUndefined();
    const ops = res.structuredContent.operations;
    expect(ops.map((o: any) => o.name)).toEqual([...SERVER_NAMES, "count_frames"]);
    expect(ops[3]).toEqual({
      name: "count_frames",
      description: "Count frames",
      category: "custom",
      kind: "read",
      recipe: true,
      params_schema: '{"n":"number"}',
    });
  });

  it("lists the recipe ops with their params and kind even with no recipes", async () => {
    const { bridge } = mockBridge([FILE], {
      error: "unknown_category",
      available: ["lint", "all"],
    });
    const client = await connect(bridge);
    const res = await list(client, "custom");
    const ops = res.structuredContent.operations;
    expect(ops.map((o: any) => o.name)).toEqual(SERVER_NAMES);
    const save = ops[0];
    expect(save).toMatchObject({ category: "custom", kind: "write" });
    expect(Object.keys(save.params).sort()).toEqual(
      ["code", "description", "kind", "name", "params_schema", "timeout_ms"].sort()
    );
    expect(save.params.name).toMatchObject({ type: "string", required: true });
    expect(ops[1]).toMatchObject({ name: "list_recipes", kind: "read" });
    expect(ops[2]).toMatchObject({ name: "delete_recipe", kind: "write" });
    expect(ops[2].params.name).toMatchObject({ type: "string", required: true });
  });

  it("category custom works with no plugin connected", async () => {
    const { bridge } = mockBridge([]);
    const client = await connect(bridge);
    await run(client, "save_recipe", SAVE);
    const res = await list(client, "custom");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.operations.map((o: any) => o.name)).toEqual([
      ...SERVER_NAMES,
      "count_frames",
    ]);
  });

  it("category all appends recipe ops and recipes, keeping the plugin's other fields", async () => {
    const { bridge } = mockBridge([FILE], {
      operations: [{ name: "lint_styles", category: "lint" }],
      total: 1,
      _hint: "keep me",
    });
    const client = await connect(bridge);
    await run(client, "save_recipe", SAVE);
    const res = await list(client, "all");
    expect(res.structuredContent.operations.map((o: any) => o.name)).toEqual([
      "lint_styles",
      ...SERVER_NAMES,
      "count_frames",
    ]);
    expect(res.structuredContent.total).toBe(5);
    expect(res.structuredContent._hint).toBe("keep me");
  });

  it("the category list always has custom, counting recipe ops and recipes", async () => {
    const reply = {
      categories: [{ name: "lint", description: "Lint", count: 3 }],
      total: 3,
      _hint: "h",
    };
    const { bridge } = mockBridge([FILE], reply);
    const client = await connect(bridge);
    const before = await list(client);
    expect(before.structuredContent.categories.map((c: any) => c.name)).toEqual(["lint", "custom"]);
    expect(before.structuredContent.categories[1].count).toBe(3);
    expect(before.structuredContent.total).toBe(6);
    expect(before.structuredContent._hint).toBe("h");
    await run(client, "save_recipe", SAVE);
    const after = await list(client);
    expect(after.structuredContent.categories[1].count).toBe(4);
    expect(after.structuredContent.total).toBe(7);
  });

  it("an unknown category reply names custom as available", async () => {
    const { bridge } = mockBridge([FILE], {
      error: "unknown_category",
      available: ["lint", "all"],
    });
    const client = await connect(bridge);
    const res = await list(client, "nope");
    expect(res.structuredContent.available).toContain("custom");
  });
});
