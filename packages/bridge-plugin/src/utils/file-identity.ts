export const VERIFIED_KEY_PLUGINDATA = "pluginos_verified_file_key";
export const SYNTHETIC_ID_PLUGINDATA = "pluginos_synthetic_id";
export const STAMPED_AT_PLUGINDATA = "pluginos_stamped_at";
export const STAMPED_NAME_PLUGINDATA = "pluginos_stamped_name";

function newSyntheticId(): string {
  return `syn_${Math.random().toString(36).slice(2, 10).padEnd(8, "0")}`;
}

/** Writes a synthetic id plus when and under which file name it was stamped. */
function stamp(figmaApi: PluginAPI, id: string): void {
  try {
    figmaApi.root.setPluginData(SYNTHETIC_ID_PLUGINDATA, id);
    figmaApi.root.setPluginData(STAMPED_AT_PLUGINDATA, String(Date.now()));
    figmaApi.root.setPluginData(STAMPED_NAME_PLUGINDATA, figmaApi.root.name ?? "");
  } catch {
    console.warn("[PluginOS] Could not persist synthetic id (file may be read-only)");
  }
}

/**
 * figma.fileKey is undefined without enablePrivatePluginApi (F2), so every
 * connection used to register as "unknown" — breaking key targeting and
 * colliding two open files in the server's Map. Identity priority:
 * real key → REST-verified key (set by list_comments) → stable synthetic id.
 */
export function resolveFileId(figmaApi: PluginAPI): string {
  if (figmaApi.fileKey) return figmaApi.fileKey;
  const verified = figmaApi.root.getPluginData(VERIFIED_KEY_PLUGINDATA);
  if (verified) return verified;
  let synthetic = figmaApi.root.getPluginData(SYNTHETIC_ID_PLUGINDATA);
  if (!synthetic) {
    synthetic = newSyntheticId();
    stamp(figmaApi, synthetic);
  }
  return synthetic;
}

/**
 * Called when the server reports that another connected file already holds
 * this file's id (a duplicated Figma file carries the original's root plugin
 * data). Stamps a fresh synthetic id and drops a copied REST-verified key, so
 * resolveFileId returns the new id from now on. A real figma.fileKey cannot
 * be changed; then newId === oldId and the caller should not re-register.
 */
export function restampFileId(figmaApi: PluginAPI): { oldId: string; newId: string } {
  const oldId = resolveFileId(figmaApi);
  if (figmaApi.fileKey) return { oldId, newId: oldId };
  let fresh = newSyntheticId();
  while (fresh === oldId) fresh = newSyntheticId();
  try {
    figmaApi.root.setPluginData(VERIFIED_KEY_PLUGINDATA, "");
  } catch {
    // read-only file: stamp() below warns
  }
  stamp(figmaApi, fresh);
  return { oldId, newId: fresh };
}
