import { describe, it, expect } from "vitest";
import type { FileInfo } from "@pluginos/shared";
import { resolveTarget } from "../targeting.js";
import { GENERIC_NO_PLUGIN_TEXT } from "../first-run.js";
import type { Session } from "../sessions/session-registry.js";

function file(fileId: string, fileName: string, lastUserActivityAt: number): FileInfo {
  return {
    fileId,
    fileName,
    currentPage: "Page 1",
    editorType: "figma",
    background: false,
    stale: false,
    lastUserActivityAt,
    targetedBy: [],
  };
}

function session(over: Partial<Session> = {}): Session {
  return {
    id: "s1",
    label: "Test",
    targetFileId: null,
    clientSupportsElicitation: false,
    ...over,
  };
}

const A = file("id-a", "A", 200);
const B = file("id-b", "B", 100);
const both = [A, B];

describe("resolveTarget (spec 6.3)", () => {
  it("explicit name, case-insensitive → that file, and it becomes sticky", () => {
    const s = session({ targetFileId: "id-a" });
    expect(resolveTarget(both, "b", s, "write")).toEqual({ fileId: "id-b" });
    expect(s.targetFileId).toBe("id-b");
  });

  it("explicit id → that file", () => {
    expect(resolveTarget(both, "id-a", session(), "write")).toEqual({ fileId: "id-a" });
  });

  it("sticky target with no request → sticky file", () => {
    expect(resolveTarget(both, undefined, session({ targetFileId: "id-a" }), "write")).toEqual({
      fileId: "id-a",
    });
  });

  it("one file only → that file, and it becomes sticky", () => {
    const s = session();
    expect(resolveTarget([B], undefined, s, "write")).toEqual({ fileId: "id-b" });
    expect(s.targetFileId).toBe("id-b");
  });

  it("two files, no target, read, no elicitation → most recently active with note", () => {
    const s = session();
    const r = resolveTarget(both, undefined, s, "read") as { fileId: string; note?: string };
    expect(r.fileId).toBe("id-a");
    expect(r.note).toContain("A");
    expect(s.targetFileId).toBeNull();
  });

  it("two files, no target, write, no elicitation → error naming both", () => {
    const r = resolveTarget(both, undefined, session(), "write") as { error: string };
    expect(r.error).toContain("A");
    expect(r.error).toContain("B");
  });

  it("two files, no target, client supports elicitation → needsChoice", () => {
    const r = resolveTarget(
      both,
      undefined,
      session({ clientSupportsElicitation: true }),
      "write"
    ) as { needsChoice: FileInfo[] };
    expect(r.needsChoice).toHaveLength(2);
  });

  it("request matching nothing → error listing names", () => {
    const r = resolveTarget(both, "nope", session(), "read") as { error: string };
    expect(r.error).toContain("nope");
    expect(r.error).toContain("A");
    expect(r.error).toContain("B");
  });

  it("no files → no plugin connected error", () => {
    const r = resolveTarget([], undefined, session(), "read") as { error: string };
    expect(r.error).toContain("No plugin connected");
  });

  it("no-plugin text names the exact next step", () => {
    expect(GENERIC_NO_PLUGIN_TEXT).toContain("Plugins → Development → PluginOS Bridge");
    expect(GENERIC_NO_PLUGIN_TEXT).toContain("npx pluginos setup");
    expect(GENERIC_NO_PLUGIN_TEXT).toContain("Import plugin from manifest");
  });

  it("target file gone: says reconnecting, never offers another file", () => {
    const s = session({ targetFileId: "X", targetFileName: "Mine" });
    const r = resolveTarget([B], undefined, s, "read");
    expect(r).not.toHaveProperty("fileId");
    expect((r as { error: string }).error).toContain('"Mine" (X) is not connected right now');
    expect((r as { error: string }).error).toContain("wait_for_reconnect");
    expect((r as { error: string }).error).not.toContain("id-b");
    expect(s.targetFileId).toBe("X");
  });

  it("lone file another session targets: write refused, read not sticky", () => {
    const others = (id: string) => (id === "id-b" ? ["Steve"] : []);
    const w = resolveTarget([B], undefined, session(), "write", others) as { error: string };
    expect(w.error).toContain("Steve");
    const s = session();
    const r = resolveTarget([B], undefined, s, "read", others) as { fileId: string; note: string };
    expect(r.fileId).toBe("id-b");
    expect(r.note).toContain("Steve");
    expect(s.targetFileId).toBeNull();
    const e = resolveTarget(
      [B],
      undefined,
      session({ clientSupportsElicitation: true }),
      "write",
      others
    ) as { needsChoice: FileInfo[] };
    expect(e.needsChoice).toHaveLength(1);
  });

  it("rename keeps target", () => {
    const s = session({ targetFileId: "X" });
    expect(resolveTarget([file("X", "Renamed", 1), B], undefined, s, "write")).toEqual({
      fileId: "X",
    });
  });
});

describe("resolveTarget: explicit file sharing a name with the own target", () => {
  const mine = file("id-mine", "Untitled", 200);
  const theirs = file("id-theirs", "Untitled", 100);
  const others = (id: string) => (id === "id-theirs" ? ["Claude (Steve)"] : []);

  it("own target disconnected, other session's same-named file connected → not connected, never the other file", () => {
    const s = session({ targetFileId: "id-mine", targetFileName: "Untitled" });
    const r = resolveTarget([theirs], "untitled", s, "write", others) as { error: string };
    expect(r.error).toMatch(/not connected right now/);
    expect(r.error).not.toContain("id-theirs");
    expect(s.targetFileId).toBe("id-mine");
  });

  it("same for reads", () => {
    const s = session({ targetFileId: "id-mine", targetFileName: "Untitled" });
    const r = resolveTarget([theirs], "Untitled", s, "read", others) as { error: string };
    expect(r.error).toMatch(/not connected right now/);
    expect(s.targetFileId).toBe("id-mine");
  });

  it("both connected under the same name → the session's own file, not an ambiguity error", () => {
    const s = session({ targetFileId: "id-mine", targetFileName: "Untitled" });
    expect(resolveTarget([mine, theirs], "Untitled", s, "write", others)).toEqual({
      fileId: "id-mine",
    });
  });

  it("naming the other file by id still reaches it", () => {
    const s = session({ targetFileId: "id-mine", targetFileName: "Untitled" });
    expect(resolveTarget([mine, theirs], "id-theirs", s, "write", others)).toEqual({
      fileId: "id-theirs",
    });
  });
});
