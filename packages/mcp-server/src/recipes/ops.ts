import type { ServerOpName } from "@pluginos/shared";
import { runLint } from "../lint/index.js";
import {
  RecipeError,
  deleteRecipe,
  listRecipes,
  saveRecipe,
  type Recipe,
  type RecipeMeta,
} from "./store.js";

/** Default and bounds of a recipe's script timeout (ms). */
export const RECIPE_DEFAULT_TIMEOUT_MS = 30_000;
export const RECIPE_MIN_TIMEOUT_MS = 1_000;
export const RECIPE_MAX_TIMEOUT_MS = 120_000;

const HINTS: Record<string, string> = {
  invalid_name: "Use 3-40 chars of a-z, 0-9 and _, starting with a letter.",
  name_taken: "Pick another name: built-in operations cannot be replaced.",
  too_large: "Shorten the code to at most 65536 bytes.",
  lint_failed: "Fix the lint errors listed in messages, then save again.",
  invalid_param:
    "Check the params: name, description, kind, code (params_schema, timeout_ms optional).",
};

function invalidParam(param: string, reason: string): Record<string, unknown> {
  return { error: "invalid_param", param, reason, _hint: HINTS.invalid_param };
}

function save(params: Record<string, unknown>, savedBy: string): Record<string, unknown> {
  const { name, description, kind = "write", params_schema, timeout_ms, code } = params;
  if (typeof name !== "string") return invalidParam("name", "name is required (a string).");
  if (typeof code !== "string") return invalidParam("code", "code is required (a string).");
  if (typeof description !== "string") {
    return invalidParam("description", "description is required (a string).");
  }
  if (kind !== "read" && kind !== "write") {
    return invalidParam("kind", 'kind must be "read" or "write".');
  }
  if (params_schema !== undefined && typeof params_schema !== "string") {
    return invalidParam("params_schema", "params_schema must be a string (e.g. JSON).");
  }
  if (timeout_ms !== undefined && (typeof timeout_ms !== "number" || !isFinite(timeout_ms))) {
    return invalidParam("timeout_ms", "timeout_ms must be a number.");
  }
  try {
    saveRecipe({ name, description, kind, params_schema, timeout_ms, code, savedBy });
  } catch (err) {
    if (err instanceof RecipeError) {
      return {
        error: err.code,
        name,
        reason: err.message,
        ...(err.messages ? { messages: err.messages } : {}),
        _hint: HINTS[err.code],
      };
    }
    return { error: "save_failed", name, reason: (err as Error).message };
  }
  const warnings = runLint(code).filter((l) => l.severity !== "error");
  return {
    saved: name,
    kind,
    bytes: Buffer.byteLength(code, "utf8"),
    ...(warnings.length > 0 ? { lint: warnings } : {}),
    _hint: `Run it with run_operation({ name: "${name}", params }); the code reads them as \`params\`.`,
  };
}

/** Answer a daemon-side op (SERVER_OPS); never reaches the plugin. */
export function runServerOp(
  name: ServerOpName,
  params: Record<string, unknown>,
  savedBy: string
): Record<string, unknown> {
  if (name === "save_recipe") return save(params, savedBy);
  if (name === "delete_recipe") {
    const target = params.name;
    if (typeof target !== "string") return invalidParam("name", "name is required (a string).");
    if (!deleteRecipe(target)) {
      return {
        error: "not_found",
        name: target,
        _hint: "list_recipes shows the saved recipes.",
      };
    }
    return { deleted: target };
  }
  const recipes = listRecipes();
  return { recipes, total: recipes.length };
}

/** list_operations entry of a saved recipe. */
export function recipeEntry(m: RecipeMeta): Record<string, unknown> {
  return {
    name: m.name,
    description: m.description,
    category: "custom",
    kind: m.kind,
    recipe: true,
    ...(m.params_schema !== undefined ? { params_schema: m.params_schema } : {}),
  };
}

/** The recipe's script: params as a JSON literal (never interpolated), then its code. */
export function recipeScript(recipe: Recipe, params: Record<string, unknown> | undefined): string {
  // U+2028/2029 are valid JSON but line terminators in pre-ES2019 JS.
  const json = JSON.stringify(params ?? {})
    .split(String.fromCharCode(0x2028))
    .join("\\u2028")
    .split(String.fromCharCode(0x2029))
    .join("\\u2029");
  return "var params = " + json + ";\n" + recipe.code;
}

/** clamp(recipe.timeout_ms ?? 30000, 1000, 120000). */
export function recipeTimeout(recipe: Recipe): number {
  const t = recipe.timeout_ms ?? RECIPE_DEFAULT_TIMEOUT_MS;
  return Math.min(RECIPE_MAX_TIMEOUT_MS, Math.max(RECIPE_MIN_TIMEOUT_MS, t));
}
