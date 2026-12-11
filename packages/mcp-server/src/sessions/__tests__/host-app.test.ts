import { describe, it, expect } from "vitest";
import { detectHostApp, sessionLabel, clientDisplayName } from "../host-app.js";

describe("detectHostApp (injected ancestry)", () => {
  it("a --user-data-dir profile yields its basename", () => {
    expect(
      detectHostApp([
        "/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@0.8.0",
        "/Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/Users/x/Library/Application Support/Steve",
      ])
    ).toBe("Steve");
  });

  it("plain Claude.app yields Claude", () => {
    expect(detectHostApp(["/Applications/Claude.app/Contents/MacOS/Claude"])).toBe("Claude");
  });

  it("claude-code beneath Claude.app yields Claude Code", () => {
    expect(
      detectHostApp([
        "node /Users/x/.npm/_npx/abc/node_modules/@anthropic-ai/claude-code/cli.js",
        "/applications/claude.app/Contents/MacOS/claude",
      ])
    ).toBe("Claude Code");
  });

  it("no recognisable ancestor yields unknown", () => {
    expect(detectHostApp(["/bin/zsh", "/sbin/launchd"])).toBe("unknown");
    expect(detectHostApp([])).toBe("unknown");
  });
});

describe("sessionLabel", () => {
  it("combines client name and host profile", () => {
    expect(sessionLabel("claude-ai", "Steve", "")).toBe("Claude (Steve)");
  });

  it("does not repeat a host that matches the client", () => {
    expect(sessionLabel("claude-ai", "Claude", "")).toBe("Claude");
    expect(sessionLabel("claude-code", "Claude Code", "")).toBe("Claude Code");
  });

  it("falls back to the client name when the host is unknown", () => {
    expect(sessionLabel("my-custom-agent", "unknown", "")).toBe("my-custom-agent");
    expect(sessionLabel("cursor-vscode", "unknown", "")).toBe("Cursor");
    expect(sessionLabel(undefined, "unknown", "")).toBe("unknown");
  });

  it("the override wins", () => {
    expect(sessionLabel("claude-ai", "Steve", "Design bot")).toBe("Design bot");
  });
});

describe("clientDisplayName", () => {
  const cases: Array<[string, string]> = [
    ["claude-code", "Claude Code"],
    ["claude-ai", "Claude"],
    ["local-agent-mode-claude-ai", "Cowork"],
    ["local-agent-mode", "Cowork"],
    ["cursor-vscode", "Cursor"],
    ["windsurf-client", "Windsurf"],
    ["codeium-agent", "Windsurf"],
    ["codex-mcp-client", "Codex"],
    ["Visual Studio Code", "VS Code"],
    ["vscode-copilot", "VS Code"],
    ["cline", "Cline"],
    ["zed", "Zed"],
    ["goose", "Goose"],
  ];
  for (const [raw, label] of cases) {
    it(`${raw} -> ${label}`, () => expect(clientDisplayName(raw)).toBe(label));
  }

  it("matches case-insensitively", () => {
    expect(clientDisplayName("CURSOR")).toBe("Cursor");
    expect(clientDisplayName("Claude-Code")).toBe("Claude Code");
  });

  it("zed and cline match whole words only", () => {
    expect(clientDisplayName("customized-agent")).toBe("customized-agent");
    expect(clientDisplayName("incline-bot")).toBe("incline-bot");
    expect(clientDisplayName("cline-vscode")).toBe("Cline");
    expect(clientDisplayName("zed-editor")).toBe("Zed");
  });

  it("shows a raw name that matches no rule as it is", () => {
    expect(clientDisplayName("my-custom-agent")).toBe("my-custom-agent");
  });

  it("keeps the host suffix rule and the override", () => {
    expect(sessionLabel("local-agent-mode-claude-ai", "Steve", "")).toBe("Cowork (Steve)");
    expect(sessionLabel("cursor", "Steve", "Mine")).toBe("Mine");
  });
});
