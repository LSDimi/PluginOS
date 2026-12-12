import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { READ_ONLY_OPS, MUTATING_OPS, isServerOp } from "@pluginos/shared";
import { stateDirV1 } from "../control/paths.js";
import { runLint } from "../lint/index.js";

/** Recipe names: lower snake case, 3-40 chars, so never a path. */
export const RECIPE_NAME = /^[a-z][a-z0-9_]{2,39}$/;
/** Largest recipe code (bytes, UTF-8). */
export const RECIPE_MAX_CODE_BYTES = 65536;
/** Longest description and params_schema (chars). */
export const RECIPE_MAX_DESCRIPTION = 300;
export const RECIPE_MAX_PARAMS_SCHEMA = 4096;

export type RecipeKind = "read" | "write";

export interface RecipeMeta {
  name: string;
  description: string;
  kind: RecipeKind;
  params_schema?: string;
  timeout_ms?: number;
  savedBy: string;
  savedAt: string;
}

export interface Recipe extends RecipeMeta {
  code: string;
}

export interface SaveRecipeInput {
  name: string;
  description: string;
  kind: RecipeKind;
  params_schema?: string;
  timeout_ms?: number;
  code: string;
  savedBy: string;
}

export type RecipeErrorCode =
  | "invalid_name"
  | "name_taken"
  | "too_large"
  | "lint_failed"
  | "invalid_param";

/** A rejected save; `code` leads the error the agent sees. */
export class RecipeError extends Error {
  constructor(
    readonly code: RecipeErrorCode,
    message: string,
    readonly messages?: string[],
    /** The offending param, for invalid_param. */
    readonly param?: string
  ) {
    super(message);
    this.name = "RecipeError";
  }
}

/** `<stateDirV1>/recipes`: daemon state, never inside a Figma file. */
export function recipesDir(): string {
  return join(stateDirV1(), "recipes");
}

/** A built-in (plugin or daemon) op of this name exists. */
export function isBuiltinOp(name: string): boolean {
  return READ_ONLY_OPS.has(name) || MUTATING_OPS.has(name) || isServerOp(name);
}

/** Write `data` to `path` atomically (tmp file in the same dir, then rename). */
function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, data, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // the tmp file never got written
    }
    throw err;
  }
}

/** Validate and store a recipe (replaces one saved under the same name). Throws RecipeError. */
export function saveRecipe(r: SaveRecipeInput): void {
  if (typeof r.name !== "string" || !RECIPE_NAME.test(r.name)) {
    throw new RecipeError(
      "invalid_name",
      "Recipe names are 3-40 chars of a-z, 0-9 and _, starting with a letter."
    );
  }
  if (isBuiltinOp(r.name)) {
    throw new RecipeError("name_taken", `"${r.name}" is a built-in operation.`);
  }
  const invalid = (param: string, reason: string): RecipeError =>
    new RecipeError("invalid_param", reason, undefined, param);
  if (r.kind !== "read" && r.kind !== "write") {
    throw invalid("kind", 'kind must be "read" or "write".');
  }
  if (typeof r.description !== "string") {
    throw invalid("description", "description must be a string.");
  }
  if (r.description.length > RECIPE_MAX_DESCRIPTION) {
    throw invalid("description", `description is over ${RECIPE_MAX_DESCRIPTION} chars.`);
  }
  if (r.params_schema !== undefined && typeof r.params_schema !== "string") {
    throw invalid("params_schema", "params_schema must be a string.");
  }
  if (r.params_schema !== undefined && r.params_schema.length > RECIPE_MAX_PARAMS_SCHEMA) {
    throw invalid("params_schema", `params_schema is over ${RECIPE_MAX_PARAMS_SCHEMA} chars.`);
  }
  if (
    r.timeout_ms !== undefined &&
    (typeof r.timeout_ms !== "number" || !Number.isFinite(r.timeout_ms))
  ) {
    throw invalid("timeout_ms", "timeout_ms must be a number.");
  }
  if (typeof r.code !== "string" || r.code.trim() === "") {
    throw invalid("code", "code must be a non-empty string.");
  }
  const bytes = Buffer.byteLength(r.code, "utf8");
  if (bytes > RECIPE_MAX_CODE_BYTES) {
    throw new RecipeError(
      "too_large",
      `Recipe code is ${bytes} bytes; the limit is ${RECIPE_MAX_CODE_BYTES}.`
    );
  }
  const errors = runLint(r.code).filter((l) => l.severity === "error");
  if (errors.length > 0) {
    throw new RecipeError(
      "lint_failed",
      "Recipe code has lint errors.",
      errors.map((e) => `line ${e.line}: ${e.message}`)
    );
  }
  const meta: RecipeMeta = {
    name: r.name,
    description: r.description,
    kind: r.kind,
    ...(r.params_schema !== undefined ? { params_schema: r.params_schema } : {}),
    ...(r.timeout_ms !== undefined ? { timeout_ms: r.timeout_ms } : {}),
    savedBy: r.savedBy,
    savedAt: new Date().toISOString(),
  };
  const dir = recipesDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Code first: a listed .json always has its .js.
  writeAtomic(join(dir, `${r.name}.js`), r.code);
  writeAtomic(join(dir, `${r.name}.json`), JSON.stringify(meta, null, 2) + "\n");
}

/** Parse stored metadata, or null when it is not a usable recipe. */
function readMeta(name: string): RecipeMeta | null {
  try {
    const raw = JSON.parse(readFileSync(join(recipesDir(), `${name}.json`), "utf8")) as Record<
      string,
      unknown
    >;
    if (raw.name !== name || (raw.kind !== "read" && raw.kind !== "write")) return null;
    const meta: RecipeMeta = {
      name,
      description: typeof raw.description === "string" ? raw.description : "",
      kind: raw.kind,
      savedBy: typeof raw.savedBy === "string" ? raw.savedBy : "",
      savedAt: typeof raw.savedAt === "string" ? raw.savedAt : "",
    };
    if (typeof raw.params_schema === "string") meta.params_schema = raw.params_schema;
    if (typeof raw.timeout_ms === "number" && Number.isFinite(raw.timeout_ms)) {
      meta.timeout_ms = raw.timeout_ms;
    }
    return meta;
  } catch {
    return null;
  }
}

/** The saved recipe, or null (unknown, invalid name, or unreadable files). */
export function getRecipe(name: string): Recipe | null {
  if (typeof name !== "string" || !RECIPE_NAME.test(name)) return null;
  const meta = readMeta(name);
  if (!meta) return null;
  try {
    const code = readFileSync(join(recipesDir(), `${name}.js`), "utf8");
    return { ...meta, code };
  } catch {
    return null;
  }
}

/** Every saved recipe's metadata (no code), sorted by name. */
export function listRecipes(): RecipeMeta[] {
  let entries: string[];
  try {
    entries = readdirSync(recipesDir());
  } catch {
    return [];
  }
  const out: RecipeMeta[] = [];
  for (const f of entries) {
    if (!f.endsWith(".json")) continue;
    const name = f.slice(0, -".json".length);
    if (!RECIPE_NAME.test(name)) continue;
    if (!existsSync(join(recipesDir(), `${name}.js`))) continue;
    const meta = readMeta(name);
    if (meta) out.push(meta);
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Remove a recipe's files; true when it existed. */
export function deleteRecipe(name: string): boolean {
  if (typeof name !== "string" || !RECIPE_NAME.test(name)) return false;
  let existed = false;
  // Metadata first: a half-deleted recipe is no longer listed.
  for (const ext of [".json", ".js"]) {
    try {
      unlinkSync(join(recipesDir(), name + ext));
      existed = true;
    } catch {
      // not there
    }
  }
  return existed;
}
