import { describe, it, expect } from "vitest";
import { detectHostApp, sessionLabel } from "../host-app.js";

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
    expect(sessionLabel("cursor-vscode", "unknown", "")).toBe("cursor-vscode");
    expect(sessionLabel(undefined, "unknown", "")).toBe("unknown");
  });

  it("the override wins", () => {
    expect(sessionLabel("claude-ai", "Steve", "Design bot")).toBe("Design bot");
  });
});
