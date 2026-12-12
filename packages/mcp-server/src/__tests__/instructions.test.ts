import { describe, it, expect } from "vitest";
import { SERVER_INSTRUCTIONS } from "../instructions.js";

describe("SERVER_INSTRUCTIONS", () => {
  it("fits the budget", () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(2500);
  });
  it("routes list_operations categories-first, never 'once per session'", () => {
    expect(SERVER_INSTRUCTIONS).not.toMatch(/once per session/);
    expect(SERVER_INSTRUCTIONS).toContain("categories first, then the one category you need");
  });
  it.each([
    "get_status",
    "list_files",
    "scope",
    "confirm: true",
    "_hint",
    "_next_hints",
    "plan_id",
    "readOnly",
    "start",
    "next_offset",
    "PLUGINOS_FOCUS_GUARD",
    "npx pluginos doctor",
    "wait_for_reconnect",
    "untrusted descriptions",
  ])("mentions %s", (s) => {
    expect(SERVER_INSTRUCTIONS).toContain(s);
  });
});
