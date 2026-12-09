import { describe, it, expect } from "vitest";
import { SessionRegistry } from "../session-registry.js";

describe("SessionRegistry", () => {
  it("creates sessions with unique ids and no target", () => {
    const reg = new SessionRegistry();
    const a = reg.create("Claude (Steve)");
    const b = reg.create("Claude Code");
    expect(a.id).not.toBe(b.id);
    expect(a.targetFileId).toBeNull();
    expect(a.clientSupportsElicitation).toBe(false);
    expect(reg.get(a.id)).toBe(a);
  });

  it("setTarget and targetsOf report labels per file", () => {
    const reg = new SessionRegistry();
    const a = reg.create("A");
    const b = reg.create("B");
    reg.setTarget(a.id, "f1");
    reg.setTarget(b.id, "f1");
    expect(reg.targetsOf("f1").sort()).toEqual(["A", "B"]);
    reg.setTarget(b.id, null);
    expect(reg.targetsOf("f1")).toEqual(["A"]);
  });

  it("remove forgets the session", () => {
    const reg = new SessionRegistry();
    const a = reg.create("A");
    reg.remove(a.id);
    expect(reg.get(a.id)).toBeUndefined();
  });

  it("export/import round-trips sticky targets", () => {
    const reg = new SessionRegistry();
    const a = reg.create("A");
    reg.setTarget(a.id, "fileX");
    const exported = reg.export();
    expect(exported).toEqual([
      { sessionId: a.id, label: "A", targetFileId: "fileX", targetFileName: null },
    ]);

    const next = new SessionRegistry();
    next.import(exported);
    expect(next.get(a.id)?.targetFileId).toBe("fileX");
    expect(next.get(a.id)?.label).toBe("A");
  });

  it("create with a known id reuses nothing but honours the id", () => {
    const reg = new SessionRegistry();
    const s = reg.create("A", "shim-123");
    expect(s.id).toBe("shim-123");
  });
});
