// Plan 4 operations: variables (extended collections, library coverage).
import { withHint } from "@pluginos/shared";
import { registerOperation } from "./registry";
import type { OperationContext } from "./context";
import { budgetedScan, partialFields, scanOptions, START_PARAM } from "./budget";
import { hasApi, raceWithTimeout } from "./support";

const MAX_OVERRIDES = 50;
/** The team library call can hang forever in some accounts; give up after this. */
const TEAM_LIBRARY_TIMEOUT_MS = 8000;

const SCAN_PARAMS = {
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
} as const;

// --- audit_theme_overrides ---
registerOperation({
  manifest: {
    name: "audit_theme_overrides",
    kind: "read" as const,
    description:
      "List extended variable collections (theme overrides) with their parent, modes and overridden variables.",
    category: "tokens" as const,
    nodeScope: false as const,
    params: {},
    returns:
      "{ collections: Array<{name, parent, modes, overridden, overrides: Array<{variable, mode}> (max 50)}>, _hint? }",
  },
  async execute(ctx: OperationContext) {
    const figma = ctx.figma as any;
    const all: any[] = await figma.variables.getLocalVariableCollectionsAsync();
    const extended = all.filter((c) => c && c.isExtension === true);
    if (extended.length === 0) {
      return {
        collections: [],
        _hint:
          "No extended collections in this file (extended collections need an Enterprise plan).",
      };
    }

    const varNames = new Map<string, string>();
    const collections = [];
    for (const col of extended) {
      const parent = all.filter((c) => c.id === col.parentVariableCollectionId)[0];
      const modes: Array<{ modeId: string; name: string }> = col.modes ?? [];
      const modeName = (id: string) => {
        const m = modes.filter((x) => x.modeId === id)[0];
        return m ? m.name : id;
      };
      const overrides: Array<{ variable: string; mode: string }> = [];
      let overridden = 0;
      const map: Record<string, Record<string, unknown>> = col.variableOverrides ?? {};
      for (const varId of Object.keys(map)) {
        const wanted = overrides.length < MAX_OVERRIDES;
        let name = varNames.get(varId);
        if (name === undefined && wanted) {
          const v = await figma.variables.getVariableByIdAsync(varId);
          name = v ? v.name : varId;
          varNames.set(varId, name as string);
        }
        for (const modeId of Object.keys(map[varId] ?? {})) {
          overridden++;
          if (overrides.length < MAX_OVERRIDES) {
            overrides.push({ variable: (name ?? varId) as string, mode: modeName(modeId) });
          }
        }
      }
      collections.push({
        name: col.name as string,
        parent: parent ? (parent.name as string) : (col.parentVariableCollectionId as string),
        modes: modes.map((m) => m.name),
        overridden,
        overrides,
      });
    }
    return withHint({ collections }, undefined, ["library_variable_coverage"]);
  },
});

// --- library_variable_coverage ---
const RADIUS_FIELDS = ["topLeftRadius", "topRightRadius", "bottomLeftRadius", "bottomRightRadius"];
const SPACING_FIELDS = [
  "itemSpacing",
  "counterAxisSpacing",
  "paddingLeft",
  "paddingRight",
  "paddingTop",
  "paddingBottom",
];

function isAlias(v: any): boolean {
  return !!v && typeof v === "object" && v.type === "VARIABLE_ALIAS" && typeof v.id === "string";
}

/** Every variable alias bound on a node, deduped by field + index + variable. */
function collectBindings(node: any, out: Map<string, string>): void {
  const walk = (field: string, value: any) => {
    if (isAlias(value)) {
      out.set(field + "|" + value.id, value.id);
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(field + "#" + i, v));
    } else if (value && typeof value === "object") {
      for (const k of Object.keys(value)) walk(field + "." + k, value[k]);
    }
  };
  const bv = node.boundVariables;
  if (bv && typeof bv === "object") {
    for (const k of Object.keys(bv)) walk(k, bv[k]);
  }
  for (const prop of ["fills", "strokes"]) {
    const paints = node[prop];
    if (!Array.isArray(paints)) continue;
    paints.forEach((p: any, i: number) => {
      const pb = p && p.boundVariables;
      if (pb && typeof pb === "object") {
        for (const k of Object.keys(pb))
          walk(prop + "#" + i + (k === "color" ? "" : "." + k), pb[k]);
      }
    });
  }
}

function paintIsBound(node: any, prop: string, i: number, paint: any): boolean {
  if (paint && paint.boundVariables && paint.boundVariables.color) return true;
  const arr = node.boundVariables && node.boundVariables[prop];
  return Array.isArray(arr) && !!arr[i];
}

function countUnbound(node: any): number {
  let n = 0;
  for (const prop of ["fills", "strokes"]) {
    const paints = node[prop];
    if (!Array.isArray(paints)) continue;
    paints.forEach((p: any, i: number) => {
      if (p && p.type === "SOLID" && p.visible !== false && !paintIsBound(node, prop, i, p)) n++;
    });
  }
  const bv = node.boundVariables ?? {};
  if (node.layoutMode && node.layoutMode !== "NONE") {
    for (const f of SPACING_FIELDS) {
      if (typeof node[f] === "number" && node[f] > 0 && !bv[f]) n++;
    }
  }
  if (typeof node.cornerRadius === "number") {
    if (node.cornerRadius > 0 && !RADIUS_FIELDS.some((f) => bv[f]) && !bv.cornerRadius) n++;
  } else if (node.cornerRadius !== undefined) {
    // Mixed corners: count each non-zero, unbound corner.
    for (const f of RADIUS_FIELDS) {
      if (typeof node[f] === "number" && node[f] > 0 && !bv[f]) n++;
    }
  }
  return n;
}

registerOperation({
  manifest: {
    name: "library_variable_coverage",
    kind: "read" as const,
    description:
      "Classify variable bindings as local or library and count raw (unbound) fills, strokes, spacing and radius values. Defaults to selection; pass scope: 'page' to scan the whole page.",
    category: "tokens" as const,
    defaultScope: "selection",
    params: { ...SCAN_PARAMS },
    returns:
      "{ bound_library, bound_local, unbound, by_library: Array<{library, uses}>, summary, partial?, scanned?, total?, next_offset?, _hint? }",
  },
  async execute(ctx: OperationContext) {
    const figma = ctx.figma as any;
    const varCache = new Map<string, any>();
    const getVar = async (id: string) => {
      if (!varCache.has(id)) varCache.set(id, await figma.variables.getVariableByIdAsync(id));
      return varCache.get(id);
    };

    let boundLocal = 0;
    let boundLibrary = 0;
    let unbound = 0;
    // collection id -> uses of its variables
    const libraryUses = new Map<string, number>();

    const scan = await budgetedScan(
      ctx.nodes,
      async (node: any) => {
        const bindings = new Map<string, string>();
        collectBindings(node, bindings);
        for (const id of Array.from(bindings.values())) {
          const v = await getVar(id);
          if (!v) continue;
          if (v.remote) {
            boundLibrary++;
            const key = String(v.variableCollectionId ?? "");
            libraryUses.set(key, (libraryUses.get(key) ?? 0) + 1);
          } else {
            boundLocal++;
          }
        }
        unbound += countUnbound(node);
      },
      scanOptions(ctx)
    );

    // Name libraries: collection key -> libraryName when the team library is
    // readable. The call can hang forever in some accounts, so it is raced;
    // on timeout or error the collection keys stand in for the names.
    const libNames = new Map<string, string>();
    let namesHint: string | undefined;
    if (
      libraryUses.size > 0 &&
      hasApi(figma, "teamLibrary", "getAvailableLibraryVariableCollectionsAsync")
    ) {
      const res = await raceWithTimeout<any[]>(
        () => figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync(),
        TEAM_LIBRARY_TIMEOUT_MS
      );
      if (res.ok && Array.isArray(res.value)) {
        for (const l of res.value) libNames.set(l.key, l.libraryName ?? l.name);
      } else if (!res.ok && res.timedOut) {
        namesHint =
          "Figma did not return the team library in time, so library names are shown as collection keys.";
      }
    }
    const byLibrary = new Map<string, number>();
    for (const colId of Array.from(libraryUses.keys())) {
      let label = "unknown";
      let col: any;
      try {
        col = await figma.variables.getVariableCollectionByIdAsync(colId);
      } catch {
        col = null;
      }
      if (col) label = libNames.get(col.key) ?? col.key ?? col.name ?? colId;
      byLibrary.set(label, (byLibrary.get(label) ?? 0) + (libraryUses.get(colId) ?? 0));
    }
    const by_library = Array.from(byLibrary, ([library, uses]) => ({ library, uses })).sort(
      (a, b) => b.uses - a.uses
    );

    const result = {
      bound_library: boundLibrary,
      bound_local: boundLocal,
      unbound,
      by_library: by_library.slice(0, ctx.MAX_RESULTS),
      summary: `Scanned ${scan.scanned} of ${ctx.nodes.length} nodes: ${boundLibrary} library bindings, ${boundLocal} local bindings, ${unbound} raw values (fills, strokes, spacing, radius).`,
      ...partialFields(scan),
    };
    return withHint(result, namesHint, ["find_non_style_colors", "audit_theme_overrides"]);
  },
});
