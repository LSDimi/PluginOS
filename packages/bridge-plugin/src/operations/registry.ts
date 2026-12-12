import { CATEGORY_DESCRIPTIONS } from "@pluginos/shared";
import type { EditorType, OperationManifest, OperationExecutor } from "@pluginos/shared";
import type { OperationContext } from "./context";

// Concrete executor type for this plugin
export type PluginOperationHandler = OperationExecutor<OperationContext>;

// Backward compat alias during migration
export type OperationHandler = PluginOperationHandler;

// Registry of all built-in operations
const operations = new Map<string, PluginOperationHandler>();

export function registerOperation(handler: PluginOperationHandler): void {
  operations.set(handler.manifest.name, handler);
}

export function getOperation(name: string): PluginOperationHandler | undefined {
  return operations.get(name);
}

/** Editors an op runs in: its manifest's `editors`, else Figma design only (Ruling R5). */
export function opEditors(manifest: OperationManifest): EditorType[] {
  return manifest.editors ?? ["figma"];
}

/** Whether the op runs in `editor`; with no editor known (sync-ops, tests) every op does. */
export function runsIn(manifest: OperationManifest, editor?: EditorType): boolean {
  return editor === undefined || opEditors(manifest).indexOf(editor) !== -1;
}

/** The editor this plugin runs in (`figma.editorType`), or undefined outside Figma. */
export function currentEditor(): EditorType | undefined {
  const f = (globalThis as any).figma;
  const t = f ? f.editorType : undefined;
  return typeof t === "string" ? (t as EditorType) : undefined;
}

export function listOperations(category?: string, editor?: EditorType): OperationManifest[] {
  const all = Array.from(operations.values())
    .map((op) => op.manifest)
    .filter((m) => runsIn(m, editor));
  if (category) return all.filter((op) => op.category === category);
  return all;
}

export interface CategorySummary {
  name: string;
  description: string;
  count: number;
}

/** Categories that have at least one operation (in `editor`, when given), with counts. */
export function listCategories(editor?: EditorType): CategorySummary[] {
  const counts = new Map<string, number>();
  for (const op of operations.values()) {
    if (!runsIn(op.manifest, editor)) continue;
    const c = op.manifest.category;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const descriptions = CATEGORY_DESCRIPTIONS as Record<string, string>;
  return Array.from(counts, ([name, count]) => ({
    name,
    description: descriptions[name] ?? name,
    count,
  }));
}
