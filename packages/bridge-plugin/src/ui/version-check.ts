import { PLUGINOS_PROTOCOL } from "@pluginos/shared";

/**
 * Compatibility between the plugin and the connected server is decided by the
 * integer `protocol` in SERVER_HELLO alone. Package versions never gate it:
 * any 1.x plugin works with any 1.x server that speaks the same protocol.
 * A pre-1.0 hello has no `protocol` and is never compatible.
 */
export function isCompatibleProtocol(serverProtocol: number): boolean {
  return serverProtocol === PLUGINOS_PROTOCOL;
}
