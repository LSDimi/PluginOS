import { homedir } from "node:os";
import { win32, posix } from "node:path";

/**
 * The bridge folder for this machine: `<home>/.pluginos/bridge`, joined with
 * the platform's own separator (backslashes and a drive letter on Windows).
 */
export function bridgeTargetDir(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return (platform === "win32" ? win32 : posix).join(home, ".pluginos", "bridge");
}

/** The manifest file to import in Figma. */
export function bridgeManifestPath(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): string {
  return (platform === "win32" ? win32 : posix).join(
    bridgeTargetDir(home, platform),
    "manifest.json"
  );
}

/**
 * The manifest path as shown on pages and sent over the socket: never the real
 * home directory (the page is served with CORS `*` and the socket accepts
 * Origin null, so any website could read the OS username). Both forms are
 * accepted by a file picker (Go to Folder takes `~`).
 */
export function displayManifestPath(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32"
    ? "%USERPROFILE%\\.pluginos\\bridge\\manifest.json"
    : "~/.pluginos/bridge/manifest.json";
}
