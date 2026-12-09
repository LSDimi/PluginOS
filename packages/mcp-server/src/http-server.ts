import { createServer, IncomingMessage, ServerResponse, Server } from "http";
import type { DiscoveryInfo } from "@pluginos/shared";
import { legacyUpgradeHtml } from "./legacy-upgrade-page.js";
import { getPackageVersion } from "./version.js";
import { extractPathname } from "./agent/upgrade-router.js";

export interface HttpRoutes {
  /** GET /pluginos — served on both the control and the plugin port. */
  discovery: () => DiscoveryInfo;
  /**
   * Plugin-facing routes (/ui, /ui.html, /health). Present only on the
   * plugin-port server; the control-port server leaves this out.
   */
  ui?: () => string;
}

export function createHttpServer(routes: HttpRoutes): Server {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    // CORS for the Figma plugin iframe, on the plugin port only: the
    // control port serves shims (Node, no CORS) and stays unreadable to pages.
    if (routes.ui) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const path = extractPathname(req.url);

    if (path === "/pluginos" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(routes.discovery()));
      return;
    }

    // 0.8.x bootloaders probe /state.json before fetching bare /ui.html.
    if (routes.ui && path === "/state.json" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ legacy: true }));
      return;
    }

    if (routes.ui && (path === "/ui" || path === "/ui.html")) {
      // Only 1.x bootloaders ask for ?protocol=1; anything else is an older
      // plugin whose code.js cannot run the 1.0 UI, so it gets the upgrade page.
      const isCurrent = new URL(req.url ?? "/", "http://x").searchParams.get("protocol") === "1";
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        // Prevent Figma's iframe from caching a stale UI across plugin reloads.
        "Cache-Control": "no-store, no-cache, must-revalidate",
        Pragma: "no-cache",
      });
      res.end(isCurrent ? routes.ui() : legacyUpgradeHtml(getPackageVersion()));
      return;
    }

    if (routes.ui && path === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  return server;
}
