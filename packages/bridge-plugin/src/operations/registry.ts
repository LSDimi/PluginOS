import { CATEGORY_DESCRIPTIONS } from "@pluginos/shared";
import type { OperationManifest, OperationExecutor } from "@pluginos/shared";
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

export function listOperations(category?: string): OperationManifest[] {
  const all = Array.from(operations.values()).map((op) => op.manifest);
  if (category) return all.filter((op) => op.category === category);
  return all;
}

export interface CategorySummary {
  name: string;
  description: string;
  count: number;
}

/** Categories that have at least one registered operation, with counts. */
export function listCategories(): CategorySummary[] {
  const counts = new Map<string, number>();
  for (const op of operations.values()) {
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
