import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const manifest = JSON.parse(readFileSync(join(__dirname, "..", "..", "manifest.json"), "utf8"));

describe("Figma manifest (Community-ready)", () => {
  it("allows ws/http on localhost 9500-9510 plus api.figma.com in allowedDomains", () => {
    const allowed: string[] = manifest.networkAccess.allowedDomains;
    for (let port = 9500; port <= 9510; port++) {
      expect(allowed).toContain(`ws://localhost:${port}`);
      expect(allowed).toContain(`http://localhost:${port}`);
    }
    expect(allowed).toContain("https://api.figma.com");
  });

  it("has no devAllowedDomains key", () => {
    expect(manifest.networkAccess).not.toHaveProperty("devAllowedDomains");
  });

  it("has the exact reasoning string", () => {
    expect(manifest.networkAccess.reasoning).toBe(
      "Connects only to the PluginOS server running on your own computer (localhost). Optional comment operations call api.figma.com with a token you provide. No other network access."
    );
  });
});
