import { execFileSync } from "node:child_process";

const MAX_DEPTH = 6;

/** Command lines of our ancestors, nearest first (macOS/Linux; [] elsewhere). */
function readAncestry(): string[] {
  if (process.platform === "win32") return [];
  const lines: string[] = [];
  let pid = process.ppid;
  try {
    for (let i = 0; i < MAX_DEPTH && pid > 1; i++) {
      const out = execFileSync("ps", ["-o", "ppid=,command=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 1000,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const m = /^(\d+)\s+(.*)$/s.exec(out);
      if (!m) break;
      lines.push(m[2]);
      pid = Number(m[1]);
    }
  } catch {
    // ps unavailable or the process vanished: use what we have
  }
  return lines;
}

function isClaudeCode(cmd: string): boolean {
  if (/claude-code/i.test(cmd)) return true;
  // The native Claude Code binary is a bare `claude` executable (not the app bundle).
  const exe = cmd.trim().split(/\s+/)[0] ?? "";
  return !/\.app\//i.test(exe) && /(^|\/)claude$/i.test(exe);
}

function userDataDirName(cmd: string): string | null {
  // The path may contain spaces ("Application Support"): it runs to the next ` --flag` or the end.
  const m = /--user-data-dir=(.+?)(?=\s--|$)/.exec(cmd);
  if (!m) return null;
  const path = m[1]
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/[/\\]+$/, "");
  const base = path.split(/[/\\]/).pop();
  return base ? base : null;
}

/**
 * Which app hosts this session, from the parent process command lines:
 * "Claude Code", "Cowork", a Claude.app `--user-data-dir` profile name
 * (e.g. "Steve"), "Claude", or "unknown". Pass `ancestry` in tests.
 */
export function detectHostApp(ancestry: string[] = readAncestry()): string {
  if (ancestry.some(isClaudeCode)) return "Claude Code";
  if (ancestry.some((c) => /cowork/i.test(c))) return "Cowork";
  const claudeApp = ancestry.filter((c) => /claude\.app\//i.test(c));
  for (const c of claudeApp) {
    const profile = userDataDirName(c);
    if (profile) return profile;
  }
  return claudeApp.length > 0 ? "Claude" : "unknown";
}

/** First match wins; a client name matches when it contains the needle (case-insensitive). */
const CLIENT_RULES: Array<[RegExp, string]> = [
  [/local-agent-mode/i, "Cowork"], // before claude-ai: Cowork reports "local-agent-mode-claude-ai"
  [/claude-code/i, "Claude Code"],
  [/claude-ai/i, "Claude"],
  [/cursor/i, "Cursor"],
  [/windsurf|codeium/i, "Windsurf"],
  [/codex/i, "Codex"],
  [/(^|[^a-z])cline([^a-z]|$)/i, "Cline"], // before VS Code: "cline-vscode" is Cline
  [/visual studio code|vscode/i, "VS Code"],
  [/(^|[^a-z])zed([^a-z]|$)/i, "Zed"],
  [/goose/i, "Goose"],
];

/** Readable name for an MCP client name; names that match no rule are returned as they are. */
export function clientDisplayName(clientName: string): string {
  for (const [re, label] of CLIENT_RULES) if (re.test(clientName)) return label;
  return clientName;
}

/**
 * Human label for a session, e.g. "Claude (Steve)" or "Claude Code".
 * PLUGINOS_SESSION_LABEL overrides it.
 */
export function sessionLabel(
  clientName: string | undefined,
  hostApp: string,
  override: string | undefined = process.env.PLUGINOS_SESSION_LABEL
): string {
  if (override && override.trim()) return override.trim();
  const base = clientName ? clientDisplayName(clientName) : undefined;
  if (!base) return hostApp;
  if (hostApp === "unknown" || hostApp === base) return base;
  return `${base} (${hostApp})`;
}
