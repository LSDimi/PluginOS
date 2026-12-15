import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeManifestPath, displayManifestPath } from "./bridge-paths.js";
import { stateDirV1 } from "./control/paths.js";
import { defaultRun, revealAndCopy } from "./cli/setup.js";
import { installBridge } from "./cli/install.js";

/**
 * What a person who sees "No plugin connected" has to do next depends on how
 * far they got: the plugin files may not be installed, installed but never
 * imported in Figma, or imported and simply not running right now.
 */
export type FirstRunStage = "no_bridge_files" | "never_connected" | "connected_before";

/** Kept in `<state>/v1/first-run.json`. */
export interface FirstRunMarker {
  /** When a plugin first connected to a server on this machine. */
  pluginConnectedAt?: string;
  /** When the manifest was shown in the file manager (done once, ever). */
  revealedAt?: string;
}

/** Everything first-run guidance touches outside itself, injectable for tests. */
export interface FirstRunEnv {
  platform: NodeJS.Platform;
  /** The real manifest path: only ever passed to `reveal`, never shown. */
  manifestPath: string;
  /** The running package version; a prerelease pins the setup command. */
  version?: string;
  manifestExists(): boolean;
  readMarker(): FirstRunMarker | null;
  writeMarker(marker: FirstRunMarker): void;
  /**
   * Show the manifest in the file manager and copy its path. Fire and forget.
   * Absent: never reveal (and never say so).
   */
  reveal?: (manifestPath: string) => void;
  /**
   * Install the Figma plugin files into the bridge folder. Present only for
   * the one-file installer (.mcpb), which carries them; true when it worked.
   */
  installBridge?: () => Promise<boolean>;
}

export type FirstStartResult = "installed" | "present" | "failed" | "skipped";

const RUN_STEP =
  'Then run Plugins → Development → PluginOS Bridge and wait for the green "Connected".';

/** The text when no first run is installed (tests, or a process that never set one up). */
export const GENERIC_NO_PLUGIN_TEXT =
  "No plugin connected. Tell the user to run PluginOS Bridge in their Figma file (Plugins → Development → PluginOS Bridge). " +
  "Not installed yet? Run `npx pluginos setup` in Terminal, then in Figma choose Plugins → Development → Import plugin from manifest… " +
  `and pick ${displayManifestPath()}.`;

export class FirstRun {
  private marker: FirstRunMarker | null | undefined;

  constructor(private readonly env: FirstRunEnv) {}

  stage(): FirstRunStage {
    if (this.load().pluginConnectedAt) return "connected_before";
    let installed: boolean;
    try {
      installed = this.env.manifestExists();
    } catch {
      installed = false;
    }
    return installed ? "never_connected" : "no_bridge_files";
  }

  /**
   * One-file installer only: on the first start, put the Figma plugin files
   * in place and show manifest.json in Finder or File Explorer (once ever),
   * so the next step (importing it in Figma) is already in front of the user.
   */
  async installOnFirstStart(): Promise<FirstStartResult> {
    const install = this.env.installBridge;
    if (!install) return "skipped";
    let present: boolean;
    try {
      present = this.env.manifestExists();
    } catch {
      present = false;
    }
    if (present) return "present";
    let ok: boolean;
    try {
      ok = await install();
    } catch {
      ok = false;
    }
    if (!ok) return "failed";
    this.revealOnce();
    return "installed";
  }

  /** Record the first plugin connection on this machine (written once). */
  markConnected(): void {
    const m = this.load();
    if (m.pluginConnectedAt) return;
    this.save({ ...m, pluginConnectedAt: new Date().toISOString() });
  }

  /**
   * The next step for the user, addressed to the agent. The first time the
   * plugin is installed but has never connected, also shows the manifest in
   * Finder or File Explorer and copies its path (once per machine).
   */
  noPluginText(): string {
    const stage = this.stage();
    const path = displayManifestPath(this.env.platform);
    const pick = `choose Plugins → Development → Import plugin from manifest… and pick ${path}${this.pickTip()}.`;
    if (stage === "connected_before") {
      return (
        "No plugin connected. Tell the user to open their Figma file and run PluginOS Bridge from the Plugins menu " +
        "(Plugins → Development → PluginOS Bridge if they imported it), or close and reopen it if it is already open. " +
        "Then call wait_for_reconnect."
      );
    }
    if (stage === "no_bridge_files") {
      return (
        "No plugin connected: the PluginOS Figma plugin is not installed on this computer yet. " +
        `Tell the user to run \`${this.setupCommand()}\` in Terminal, then open Figma desktop and a file they can edit, and ${pick} ` +
        `${RUN_STEP} Call wait_for_reconnect once they have.`
      );
    }
    const revealed = this.revealOnce();
    return (
      "No plugin connected yet: PluginOS is installed and one step is left in Figma. " +
      `Tell the user to open Figma desktop and a file they can edit, then ${pick}` +
      (revealed ? ` ${revealed}` : "") +
      ` ${RUN_STEP} If they imported it before, they only need to run it. Call wait_for_reconnect once they have.`
    );
  }

  private pickTip(): string {
    if (this.env.platform === "darwin")
      return " (easiest: drag manifest.json from Finder into the file window; or press ⌘⇧G there and paste the path)";
    if (this.env.platform === "win32") return " (paste the path into the File name box)";
    return "";
  }

  private setupCommand(): string {
    const v = this.env.version;
    return v && v.includes("-") ? `npx -y pluginos@${v} setup` : "npx pluginos setup";
  }

  /** Reveal the manifest the first time only; the sentence to add, or "". */
  private revealOnce(): string {
    const { platform, reveal } = this.env;
    if (!reveal || (platform !== "darwin" && platform !== "win32")) return "";
    const m = this.load();
    if (m.revealedAt) return "";
    this.save({ ...m, revealedAt: new Date().toISOString() });
    try {
      reveal(this.env.manifestPath);
    } catch {
      return "";
    }
    const manager = platform === "darwin" ? "Finder" : "File Explorer";
    return `${manager} now shows the file and its path is on the clipboard.`;
  }

  private load(): FirstRunMarker {
    if (this.marker === undefined) {
      try {
        this.marker = this.env.readMarker();
      } catch {
        this.marker = null;
      }
    }
    return this.marker ?? {};
  }

  private save(marker: FirstRunMarker): void {
    this.marker = marker;
    try {
      this.env.writeMarker(marker);
    } catch {
      // Guidance must never fail a tool call; the in-memory copy still holds.
    }
  }
}

/** The real machine: bridge folder, `<state>/v1/first-run.json`, Finder or File Explorer. */
export function defaultFirstRunEnv(version?: string): FirstRunEnv {
  const platform = process.platform;
  const manifestPath = bridgeManifestPath();
  const markerPath = () => join(stateDirV1(), "first-run.json");
  return {
    platform,
    manifestPath,
    version,
    manifestExists: () => existsSync(manifestPath),
    readMarker: () => JSON.parse(readFileSync(markerPath(), "utf8")) as FirstRunMarker,
    writeMarker: (marker) => {
      mkdirSync(stateDirV1(), { recursive: true });
      const tmp = `${markerPath()}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(marker));
      renameSync(tmp, markerPath());
    },
    reveal: (p) => {
      void revealAndCopy(p, platform, defaultRun).catch(() => {});
    },
    // Only the one-file installer carries the plugin files and installs them
    // on its own; npx users get them from `pluginos setup`.
    ...(process.env.PLUGINOS_INSTALL_SOURCE === "mcpb"
      ? { installBridge: async () => (await installBridge()).ok }
      : {}),
  };
}

let active: FirstRun | null = null;

/** Set at startup by the real server; tests leave it unset or inject their own. */
export function installFirstRun(firstRun: FirstRun | null): void {
  active = firstRun;
}

/** What to tell the user when no plugin is connected. */
export function noPluginText(): string {
  return active ? active.noPluginText() : GENERIC_NO_PLUGIN_TEXT;
}

/** A plugin connected: remember that this machine has a working plugin. */
export function notePluginConnected(): void {
  active?.markConnected();
}
