// Plan 4 operations: shaders (list, apply, audit usage).
import { withHint } from "@pluginos/shared";
import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";
import { nodesFromIds, planOver } from "./plan-util";
import { hasApi, parseJsonParam, unsupported } from "./support";

/** How long to wait for Figma's shader API, which can hang in some accounts. */
const SHADER_API_TIMEOUT_MS = 8000;
const TIMEOUT_REASON = "Figma did not return the shader list in time";
const MAX_NODES_PER_SHADER = 20;

type Raced<T> = { ok: true; value: T } | { ok: false; timedOut: boolean; error?: unknown };

/** Race a Figma shader call against the timeout; never throws. */
function raceShaderCall<T>(call: () => Promise<T>): Promise<Raced<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, timedOut: true }), SHADER_API_TIMEOUT_MS);
    let p: Promise<T>;
    try {
      p = Promise.resolve(call());
    } catch (error) {
      clearTimeout(timer);
      resolve({ ok: false, timedOut: false, error });
      return;
    }
    p.then(
      (value) => {
        clearTimeout(timer);
        resolve({ ok: true, value });
      },
      (error) => {
        clearTimeout(timer);
        resolve({ ok: false, timedOut: false, error });
      }
    );
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface PropDef {
  name?: string;
  type?: string;
  defaultValue?: unknown;
}

/** `propertyDefinitions` is a map `{ [defId]: def }` (no id field). */
function defEntries(shader: any): Array<{ id: string; def: PropDef }> {
  const defs = shader && shader.propertyDefinitions;
  if (!defs || typeof defs !== "object") return [];
  return Object.keys(defs).map((id) => ({ id, def: defs[id] as PropDef }));
}

// --- list_shaders ---
registerOperation({
  manifest: {
    name: "list_shaders",
    kind: "read" as const,
    description:
      "List the shaders available to this file (file, library and user shaders) with their property definitions.",
    category: "shaders" as const,
    nodeScope: false as const,
    params: {
      type: {
        type: "string",
        required: false,
        description: "Filter by shader type: 'effect' or 'fill'",
      },
    },
    returns:
      "{ shaders: Array<{id, name, type, imported, properties: Array<{name, type, default?}>}>, total } or { error: 'unsupported', reason, _hint }",
  },
  async execute(ctx: OperationContext) {
    const figma = ctx.figma as any;
    if (!hasApi(figma, "listAvailableShaders")) {
      return unsupported("this Figma version has no shader API");
    }
    const res = await raceShaderCall<any[]>(() => figma.listAvailableShaders());
    if (!res.ok) {
      if (res.timedOut) return unsupported(TIMEOUT_REASON);
      return {
        error: "shader_list_failed",
        reason: errorMessage(res.error),
        _hint: "Figma rejected the shader list request. Retry, or check the file's shader access.",
      };
    }
    const want = typeof ctx.params.type === "string" ? ctx.params.type : undefined;
    const all = (Array.isArray(res.value) ? res.value : []).filter((s) => !want || s.type === want);
    const shaders = all.slice(0, ctx.MAX_RESULTS).map((s) => ({
      id: s.id as string,
      name: s.name as string,
      type: s.type as string,
      imported: s.imported === true,
      properties: defEntries(s).map(({ def }) => {
        const p: { name: string; type: string; default?: unknown } = {
          name: def.name as string,
          type: def.type as string,
        };
        if (def.defaultValue !== undefined) p.default = def.defaultValue;
        return p;
      }),
    }));
    return withHint({ shaders, total: all.length }, undefined, ["apply_shader"]);
  },
});

// --- apply_shader ---
registerOperation({
  manifest: {
    name: "apply_shader",
    kind: "write" as const,
    touches: ["effects", "fills"],
    description:
      "Apply a shader to nodes: appends one SHADER effect, or replaces fills with one SHADER fill. Imports the shader first. Properties are given by name or id.",
    category: "shaders" as const,
    params: {
      node_ids: {
        type: "string[]",
        required: true,
        description: "Nodes to apply the shader to",
      },
      shader_id: {
        type: "string",
        required: true,
        description: "Shader id from list_shaders",
      },
      target: {
        type: "string",
        required: false,
        description: "'effect' or 'fill' (default: the shader's own type)",
      },
      properties: {
        type: "string",
        required: false,
        description: 'JSON object of shader property values, e.g. {"Intensity": 0.8}',
      },
    },
    returns:
      "{ updated, shader, skipped? } or { error: 'invalid_param' | 'unsupported', ..., _hint }",
  },
  async plan(ctx: OperationContext) {
    const targets = nodesFromIds(ctx).filter((n) => "effects" in n || "fills" in n);
    return planOver(ctx, targets, "Apply a shader to", "nodes");
  },
  async execute(ctx: OperationContext) {
    const { params, figma: rawFigma, journal } = ctx;
    const figma = rawFigma as any;

    let given: Record<string, unknown> = {};
    if (params.properties !== undefined && params.properties !== "") {
      const parsed = parseJsonParam<Record<string, unknown>>(params.properties, "properties");
      if (!parsed.ok) return parsed.error;
      const v = parsed.value;
      if (v === null || typeof v !== "object" || Array.isArray(v)) {
        return {
          error: "invalid_param",
          param: "properties",
          reason: "expected a JSON object of { propertyName: value }",
          _hint: "Pass `properties` as a valid JSON string.",
        };
      }
      given = v;
    }

    const target = params.target;
    if (target !== undefined && target !== "effect" && target !== "fill") {
      return {
        error: "invalid_param",
        param: "target",
        reason: "must be 'effect' or 'fill'",
        _hint: "Pass target: 'effect' or 'fill', or omit it to use the shader's own type.",
      };
    }

    const capable = (ctx.nodes as any[]).filter((n) => "effects" in n || "fills" in n);
    if (capable.length === 0) {
      return {
        error: "invalid_param",
        param: "node_ids",
        reason: "no node that can take a shader (needs effects or fills) was found",
        _hint: "Pass node_ids of frames, shapes or text layers that exist in this file.",
      };
    }

    if (!hasApi(figma, "importShaderById")) {
      return unsupported("this Figma version has no shader API");
    }
    const shaderId = params.shader_id as string;
    const res = await raceShaderCall<any>(() => figma.importShaderById(shaderId));
    if (!res.ok) {
      if (res.timedOut) return unsupported(TIMEOUT_REASON);
      if (hasApi(figma, "listAvailableShaders")) {
        const list = await raceShaderCall<any[]>(() => figma.listAvailableShaders());
        if (
          list.ok &&
          Array.isArray(list.value) &&
          list.value.filter((s) => s && s.id === shaderId).length === 0
        ) {
          return {
            error: "shader_not_found",
            shader_id: shaderId,
            _hint:
              "No shader with this id is available to this file. Use list_shaders for valid ids.",
          };
        }
      }
      return {
        error: "shader_import_failed",
        shader_id: shaderId,
        reason: errorMessage(res.error),
        _hint: "Figma could not import this shader. Check the id with list_shaders and retry.",
      };
    }
    const shader = res.value;
    if (
      target !== undefined &&
      (shader.type === "effect" || shader.type === "fill") &&
      target !== shader.type
    ) {
      return {
        error: "invalid_param",
        param: "target",
        reason: `shader '${shader.name}' is a ${shader.type} shader; target '${target}' does not match`,
        _hint: `Use target: '${shader.type}' or omit it.`,
      };
    }

    const entries = defEntries(shader);
    const properties: Record<string, unknown> = {};
    for (const key of Object.keys(given)) {
      let match = entries.filter((e) => e.def.name === key)[0];
      if (!match) match = entries.filter((e) => e.id === key)[0];
      if (!match) {
        const names = entries.map((e) => e.def.name).join(", ");
        return {
          error: "invalid_param",
          param: "properties",
          reason: `unknown property '${key}'. Valid names: ${names || "(none)"}`,
          _hint: "Use a property name from list_shaders for this shader.",
        };
      }
      properties[match.id] = given[key];
    }

    const kind = target ?? (shader.type === "fill" ? "fill" : "effect");
    let updated = 0;
    let skipped = 0;
    for (const node of ctx.nodes as any[]) {
      const prop = kind === "effect" ? "effects" : "fills";
      if (!(prop in node)) {
        skipped++;
        continue;
      }
      try {
        journal?.before(node, prop);
        if (kind === "effect") {
          const existing = Array.isArray(node.effects) ? node.effects : [];
          node.effects = existing.concat([
            { type: "SHADER", id: shader.id ?? shaderId, visible: true, properties },
          ]);
        } else {
          node.fills = [{ type: "SHADER", id: shader.id ?? shaderId, properties }];
        }
      } catch (error) {
        figma.commitUndo();
        return {
          error: "apply_failed",
          node_id: node.id,
          reason: errorMessage(error),
          updated,
          _hint:
            "Earlier nodes were already changed; undo them with revert (the journal recorded each change).",
        };
      }
      updated++;
    }
    figma.commitUndo();
    const out: { updated: number; shader: string; skipped?: number } = {
      updated,
      shader: shader.name as string,
    };
    if (skipped > 0) out.skipped = skipped;
    return withHint(out, undefined, ["audit_shader_usage"]);
  },
});

// --- audit_shader_usage ---
registerOperation({
  manifest: {
    name: "audit_shader_usage",
    kind: "read" as const,
    description:
      "Find nodes using shaders in effects, fills or strokes and tally uses per shader. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "shaders" as const,
    defaultScope: "selection",
    params: {
      scope: {
        type: "string",
        required: false,
        description: "'selection' (default) or 'page'",
      },
      node_ids: {
        type: "string[]",
        required: false,
        description: "Explicit node ids to act on; takes precedence over scope.",
      },
      confirm: {
        type: "boolean",
        required: false,
        description:
          "Set to true to proceed when page scan exceeds 500 nodes. Required when scope is 'page' on large pages.",
      },
      start: START_PARAM,
    },
    returns:
      "{ shaders: Array<{id, name?, uses, nodes: string[] (max 20)}>, total_uses, summary, partial?, scanned?, total?, next_offset? }",
  },
  async execute(ctx: OperationContext) {
    const tally = new Map<string, { id: string; name?: string; uses: number; nodes: string[] }>();
    let totalUses = 0;

    const scan = await budgetedScan(
      ctx.nodes,
      (node: any) => {
        for (const prop of ["effects", "fills", "strokes"]) {
          const list = node[prop];
          if (!Array.isArray(list)) continue; // figma.mixed or absent
          for (const item of list) {
            if (!item || item.type !== "SHADER") continue;
            const id = String(item.id);
            let entry = tally.get(id);
            if (!entry) {
              entry = { id, uses: 0, nodes: [] };
              if (typeof item.name === "string") entry.name = item.name;
              tally.set(id, entry);
            }
            entry.uses++;
            totalUses++;
            if (entry.nodes.length < MAX_NODES_PER_SHADER && entry.nodes.indexOf(node.id) === -1) {
              entry.nodes.push(node.id);
            }
          }
        }
      },
      scanOptions(ctx)
    );

    const shaders = Array.from(tally.values())
      .sort((a, b) => b.uses - a.uses)
      .slice(0, ctx.MAX_RESULTS);
    const result = {
      shaders,
      total_uses: totalUses,
      summary: `Scanned ${scan.scanned} of ${ctx.nodes.length} nodes. ${totalUses} shader use${totalUses === 1 ? "" : "s"} across ${tally.size} shader${tally.size === 1 ? "" : "s"}.`,
      ...partialFields(scan),
    };
    return withHint(result, undefined, ["list_shaders"]);
  },
});
