import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { listPluginosProcesses } from "../processes.js";
import { diagnose, createDiagnoser } from "../scan.js";

const PS = `  PID  PPID COMMAND
   10     1 /Applications/Claude.app/Contents/MacOS/Claude
   11    10 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@0.8.0
   20     1 /Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/Users/x/Library/Application Support/Steve
   21    20 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@0.5.0
   30     1 /usr/bin/vim notes.txt
`;

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
});

function fakeLegacy(port: number, body: unknown): Promise<void> {
  const s = createServer((req, res) => {
    if (req.url === "/state.json") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  servers.push(s);
  return new Promise((r) => s.listen(port, "127.0.0.1", () => r()));
}

describe("listPluginosProcesses", () => {
  it("finds pluginos processes with versions and host apps", async () => {
    const procs = await listPluginosProcesses(PS);
    expect(procs.map((p) => [p.pid, p.version, p.parentApp])).toEqual([
      [11, "0.8.0", "Claude"],
      [21, "0.5.0", "Steve"],
    ]);
  });
});

describe("diagnose", () => {
  it("reports legacy servers and plain-language advice", async () => {
    await fakeLegacy(9800, { version: 1, pid: 5, port: 9800, serverVersion: "0.8.0" });
    const d = await diagnose({
      portRange: [9800, 9809],
      controlPort: 9809,
      psOutput: PS,
      currentVersion: "1.0.0",
    });
    expect(d.legacyServers).toHaveLength(1);
    expect(d.legacyServers[0].serverVersion).toBe("0.8.0");
    expect(d.legacyServers[0].port).toBe(9800);
    expect(d.processes).toHaveLength(2);
    expect(d.advice).toContain(
      "Steve runs PluginOS 0.5.0 from its installed extension. Update or remove that extension, then run: npx pluginos doctor"
    );
    expect(d.advice.length).toBeGreaterThan(0);
    for (const a of d.advice) {
      expect(a).toContain("npx pluginos doctor");
      expect(a).not.toMatch(/kill|terminate|stop/i);
    }
  });

  it("advises only about pre-1.0 servers: mixed 1.x versions are supported", async () => {
    const ps = `  PID  PPID COMMAND
   10     1 /Applications/Claude.app/Contents/MacOS/Claude
   11    10 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@1.0.0-beta.1
   20     1 /Applications/Claude.app/Contents/MacOS/Claude --user-data-dir=/Users/x/Library/Application Support/Steve
   21    20 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- npx -y pluginos@1.0.0
`;
    const d = await diagnose({
      portRange: [9802, 9802],
      controlPort: 9803,
      psOutput: ps,
      currentVersion: "1.2.0",
    });
    expect(d.processes).toHaveLength(2);
    expect(d.advice).toEqual([]);
  });

  it("ignores non-legacy bodies and caches within the TTL", async () => {
    await fakeLegacy(9801, { hello: "world" });
    let t = 0;
    const run = createDiagnoser(
      { portRange: [9801, 9801], controlPort: 9808, psOutput: "" },
      10_000,
      () => t
    );
    const a = await run();
    expect(a.legacyServers).toEqual([]);
    expect(await run()).toBe(a);
    t = 10_001;
    expect(await run()).not.toBe(a);
  });
});
