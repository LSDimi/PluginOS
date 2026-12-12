import { hasApi } from "../operations/support";

export const VERIFIED_KEY_PLUGINDATA = "pluginos_verified_file_key";
export const SYNTHETIC_ID_PLUGINDATA = "pluginos_synthetic_id";
export const STAMPED_AT_PLUGINDATA = "pluginos_stamped_at";
export const STAMPED_NAME_PLUGINDATA = "pluginos_stamped_name";

function newSyntheticId(): string {
  return `syn_${Math.random().toString(36).slice(2, 10).padEnd(8, "0")}`;
}

/**
 * Ids that could not be written to the file (read-only file), kept for the
 * rest of this plugin run so every status reports the same id. Keyed by the
 * document root so separate files (and test mocks) never share an entry.
 */
const unpersisted = new WeakMap<object, string>();

/**
 * Writes a synthetic id plus when and under which file name it was stamped.
 * Returns false if the file could not be written.
 */
function stamp(figmaApi: PluginAPI, id: string): boolean {
  try {
    figmaApi.root.setPluginData(SYNTHETIC_ID_PLUGINDATA, id);
    figmaApi.root.setPluginData(STAMPED_AT_PLUGINDATA, String(Date.now()));
    figmaApi.root.setPluginData(STAMPED_NAME_PLUGINDATA, figmaApi.root.name ?? "");
    return true;
  } catch {
    console.warn("[PluginOS] Could not persist synthetic id (file may be read-only)");
    return false;
  }
}

/** Stamps `id`; if the file is read-only, keeps it in memory for this run. */
function stampOrPin(figmaApi: PluginAPI, id: string): void {
  if (stamp(figmaApi, id)) unpersisted.delete(figmaApi.root);
  else unpersisted.set(figmaApi.root, id);
}

/**
 * figma.fileKey is undefined without enablePrivatePluginApi (F2), so every
 * connection used to register as "unknown" — breaking key targeting and
 * colliding two open files in the server's Map. Identity priority:
 * real key → REST-verified key (set by list_comments) → stable synthetic id.
 * An id that could not be persisted (read-only file) is pinned in memory and
 * wins over stored data, so the id stays the same for the whole plugin run.
 */
export function resolveFileId(figmaApi: PluginAPI): string {
  if (figmaApi.fileKey) return figmaApi.fileKey;
  const pinned = unpersisted.get(figmaApi.root);
  if (pinned) return pinned;
  // An editor without root plugin data: one in-memory id for this run.
  if (!hasApi(figmaApi, "root", "getPluginData")) {
    const id = newSyntheticId();
    unpersisted.set(figmaApi.root, id);
    return id;
  }
  const verified = figmaApi.root.getPluginData(VERIFIED_KEY_PLUGINDATA);
  if (verified) return verified;
  let synthetic = figmaApi.root.getPluginData(SYNTHETIC_ID_PLUGINDATA);
  if (!synthetic) {
    synthetic = newSyntheticId();
    stampOrPin(figmaApi, synthetic);
  }
  return synthetic;
}

/**
 * Called when the server reports that another connected file already holds
 * this file's id (a duplicated Figma file carries the original's root plugin
 * data). Stamps a fresh synthetic id and drops a copied REST-verified key, so
 * resolveFileId returns the new id from now on (in memory for this run if the
 * file is read-only). A real figma.fileKey cannot be changed; then
 * newId === oldId and the caller must not answer or re-register.
 */
export function restampFileId(figmaApi: PluginAPI): { oldId: string; newId: string } {
  const oldId = resolveFileId(figmaApi);
  if (figmaApi.fileKey) return { oldId, newId: oldId };
  let fresh = newSyntheticId();
  while (fresh === oldId) fresh = newSyntheticId();
  try {
    figmaApi.root.setPluginData(VERIFIED_KEY_PLUGINDATA, "");
  } catch {
    // read-only file: the fresh id is pinned in memory below
  }
  stampOrPin(figmaApi, fresh);
  return { oldId, newId: fresh };
}
