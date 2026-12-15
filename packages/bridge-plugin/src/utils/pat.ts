export const PAT_STORAGE_KEY = "pluginos_pat";
/** When the token was saved: Figma tokens expire (90 days at most). */
export const PAT_SAVED_AT_KEY = "pluginos_pat_saved_at";

export async function getPat(figmaApi: PluginAPI): Promise<string | null> {
  const raw = (await figmaApi.clientStorage.getAsync(PAT_STORAGE_KEY)) as string | undefined;
  const token = typeof raw === "string" ? raw.trim() : "";
  return token.length > 0 ? token : null;
}

export async function setPat(figmaApi: PluginAPI, token: string): Promise<void> {
  await figmaApi.clientStorage.setAsync(PAT_STORAGE_KEY, token.trim());
  await figmaApi.clientStorage.setAsync(PAT_SAVED_AT_KEY, new Date().toISOString());
}

export async function getPatSavedAt(figmaApi: PluginAPI): Promise<string | null> {
  if ((await getPat(figmaApi)) === null) return null;
  const raw = (await figmaApi.clientStorage.getAsync(PAT_SAVED_AT_KEY)) as string | undefined;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export async function clearPat(figmaApi: PluginAPI): Promise<void> {
  await figmaApi.clientStorage.deleteAsync(PAT_STORAGE_KEY);
  await figmaApi.clientStorage.deleteAsync(PAT_SAVED_AT_KEY);
}
