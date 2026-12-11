import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "http";
import type { DiscoveryInfo } from "@pluginos/shared";
import { createHttpServer } from "../http-server.js";
import { legacyUpgradeHtml } from "../legacy-upgrade-page.js";
import { homedir } from "node:os";
import { displayManifestPath } from "../bridge-paths.js";
import { getPackageVersion } from "../version.js";

const DISCOVERY: DiscoveryInfo = {
  product: "pluginos",
  protocol: 1,
  role: "daemon",
  packageVersion: "1.0.0",
  startedAt: 1,
  pluginPort: 9570,
  controlPort: 9499,
};

function request(
  port: number,
  method: string,
  path: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method, path }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("createHttpServer", () => {
  let server: http.Server;
  const PORT = 9570;
  const UI_CONTENT = "<html><body>PluginOS UI</body></html>";

  beforeAll(async () => {
    server = createHttpServer({ discovery: () => DISCOVERY, ui: () => UI_CONTENT });
    await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("GET /ui?protocol=1 returns HTML with correct content-type", async () => {
    const res = await request(PORT, "GET", "/ui?protocol=1");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toBe(UI_CONTENT);
  });

  it("GET /ui.html?protocol=1 also returns the real UI", async () => {
    const res = await request(PORT, "GET", "/ui.html?protocol=1");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toBe(UI_CONTENT);
  });

  it("bare /ui.html and /ui serve the upgrade page for 0.x plugins", async () => {
    for (const path of ["/ui.html", "/ui", "/ui.html?protocol=0"]) {
      const res = await request(PORT, "GET", path);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.body).toContain("PluginOS 1.0 needs the updated Figma plugin");
      expect(res.body).not.toBe(UI_CONTENT);
      expect(res.body).toContain(`pluginos@${getPackageVersion()}`);
      expect(res.body).toContain(`npx -y pluginos@${getPackageVersion()} install`);
      expect(res.body).toContain(displayManifestPath());
      expect(res.body).not.toContain(homedir());
      expect(res.headers["cache-control"]).toContain("no-store");
    }
  });

  it("legacyUpgradeHtml escapes the version", () => {
    const html = legacyUpgradeHtml('1.0.0"><script>alert(1)</script>');
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&#60;script&#62;alert(1)&#60;/script&#62;");
  });

  it("GET /state.json answers the 0.8.x bootloader probe with {legacy:true}", async () => {
    const res = await request(PORT, "GET", "/state.json");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ legacy: true });
    expect(res.headers["access-control-allow-origin"]).toBe("*");
  });

  it("GET /health returns JSON status ok", async () => {
    const res = await request(PORT, "GET", "/health");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(res.body)).toEqual({ status: "ok" });
  });

  it("GET /pluginos returns the discovery info", async () => {
    const res = await request(PORT, "GET", "/pluginos");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(res.body)).toEqual(DISCOVERY);
  });

  it("GET /unknown returns 404", async () => {
    const res = await request(PORT, "GET", "/unknown");
    expect(res.status).toBe(404);
    expect(res.body).toBe("Not found");
  });

  it("OPTIONS returns 204 for CORS preflight", async () => {
    const res = await request(PORT, "OPTIONS", "/ui");
    expect(res.status).toBe(204);
    expect(res.body).toBe("");
  });

  it("sets CORS headers on all responses", async () => {
    const res = await request(PORT, "GET", "/health");
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(res.headers["access-control-allow-methods"]).toContain("GET");
    expect(res.headers["access-control-allow-headers"]).toContain("Content-Type");
  });

  it("calls getUiContent factory on each /ui request (dynamic content)", async () => {
    let callCount = 0;
    const dynamicServer = createHttpServer({
      discovery: () => DISCOVERY,
      ui: () => {
        callCount++;
        return `<html>call-${callCount}</html>`;
      },
    });
    const DPORT = 9571;
    await new Promise<void>((resolve) => dynamicServer.listen(DPORT, "127.0.0.1", resolve));

    const res1 = await request(DPORT, "GET", "/ui?protocol=1");
    const res2 = await request(DPORT, "GET", "/ui?protocol=1");
    expect(res1.body).toBe("<html>call-1</html>");
    expect(res2.body).toBe("<html>call-2</html>");
    expect(callCount).toBe(2);

    await new Promise<void>((resolve) => dynamicServer.close(() => resolve()));
  });

  it("without ui routes (control server) serves /pluginos but not /ui or /health", async () => {
    const control = createHttpServer({ discovery: () => DISCOVERY });
    const CPORT = 9572;
    await new Promise<void>((resolve) => control.listen(CPORT, "127.0.0.1", resolve));
    try {
      expect((await request(CPORT, "GET", "/pluginos")).status).toBe(200);
      expect((await request(CPORT, "GET", "/ui")).status).toBe(404);
      expect((await request(CPORT, "GET", "/health")).status).toBe(404);
      expect((await request(CPORT, "GET", "/state.json")).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => control.close(() => resolve()));
    }
  });

  it("the control server sends no CORS headers (browsers cannot read it)", async () => {
    const control = createHttpServer({ discovery: () => DISCOVERY });
    const CPORT = 9573;
    await new Promise<void>((resolve) => control.listen(CPORT, "127.0.0.1", resolve));
    try {
      for (const path of ["/pluginos", "/nope"]) {
        const res = await request(CPORT, "GET", path);
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
      }
      const pre = await request(CPORT, "OPTIONS", "/pluginos");
      expect(pre.headers["access-control-allow-origin"]).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => control.close(() => resolve()));
    }
  });
});
