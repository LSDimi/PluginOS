import { isDiscoveryInfo, PLUGINOS_PROTOCOL, type DiscoveryInfo } from "@pluginos/shared";

/**
 * Protocol-based discovery of the 1.x daemon.
 *
 * Every port in 9500-9510 is probed with `GET /pluginos`. Only a valid
 * DiscoveryInfo carrying this plugin's protocol counts; pre-1.0 servers (which
 * answer /state.json and 404 /pluginos) and other protocols are ignored, so an
 * old server still running on the machine is never picked.
 *
 * Keep bootloader.html's inline probe in step with this file.
 */

export const FETCH_TIMEOUT_MS = 300;

export interface DaemonCandidate {
  port: number;
  info: DiscoveryInfo;
}

export async function fetchDiscovery(port: number): Promise<DiscoveryInfo | null> {
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(`http://localhost:${port}/pluginos`, {
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as unknown;
      if (isDiscoveryInfo(body) && body.protocol === PLUGINOS_PROTOCOL) return body;
      return null;
    } finally {
      clearTimeout(t);
    }
  } catch {
    return null;
  }
}

/** `role:"daemon"` first (a handover window can show two), then newest. */
export function rankDaemons(candidates: DaemonCandidate[]): DaemonCandidate[] {
  return candidates.slice().sort((a, b) => {
    const role = (a.info.role === "daemon" ? 0 : 1) - (b.info.role === "daemon" ? 0 : 1);
    if (role !== 0) return role;
    return b.info.startedAt - a.info.startedAt;
  });
}

export async function discoverDaemons(ports: number[]): Promise<DaemonCandidate[]> {
  const probed = await Promise.all(
    ports.map(async (port) => {
      const info = await fetchDiscovery(port);
      return info ? { port, info } : null;
    })
  );
  return rankDaemons(probed.filter((c): c is DaemonCandidate => c !== null));
}
