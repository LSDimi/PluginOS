import { request, type Server } from "node:http";
import { isDiscoveryInfo, type DiscoveryInfo } from "@pluginos/shared";

const CONTROL_HOST = "127.0.0.1";

/**
 * GET /pluginos on the control port.
 * - `null`: nothing is listening (connection refused).
 * - `"foreign"`: something answered (or accepted and hung) but it is not a
 *   valid PluginOS discovery response.
 * - otherwise the daemon's DiscoveryInfo.
 */
export function probeControl(
  port: number,
  timeoutMs = 500
): Promise<DiscoveryInfo | "foreign" | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: DiscoveryInfo | "foreign" | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const req = request({ host: CONTROL_HOST, port, path: "/pluginos", method: "GET" }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        done("foreign");
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        // A real discovery body is tiny; don't buffer an unbounded foreign stream.
        if (body.length > 64 * 1024) {
          req.destroy();
          done("foreign");
        }
      });
      res.on("end", () => {
        try {
          const parsed: unknown = JSON.parse(body);
          done(isDiscoveryInfo(parsed) ? parsed : "foreign");
        } catch {
          done("foreign");
        }
      });
      res.on("error", () => done("foreign"));
    });
    const timer = setTimeout(() => {
      req.destroy();
      // Connection-phase timeouts can't happen on loopback without a listener
      // (it refuses immediately), so a timeout means a listener that hangs.
      done("foreign");
    }, timeoutMs);
    req.on("error", (err: NodeJS.ErrnoException) => {
      done(err.code === "ECONNREFUSED" ? null : "foreign");
    });
    req.end();
  });
}

/**
 * Atomically claim the control port. The kernel guarantees one listener per
 * address and frees it the instant the holder dies, so this replaces the
 * old pid/lockfile singleton. `"busy"` means someone else holds it.
 */
export function bindControl(port: number, server: Server): Promise<"bound" | "busy"> {
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      server.removeListener("error", onError);
      server.removeListener("listening", onListening);
    };
    const onError = (err: NodeJS.ErrnoException): void => {
      cleanup();
      if (err.code === "EADDRINUSE") resolve("busy");
      else reject(err);
    };
    const onListening = (): void => {
      cleanup();
      resolve("bound");
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, CONTROL_HOST);
  });
}
