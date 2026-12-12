/**
 * Ops the daemon answers itself (saved recipes). They never reach the plugin
 * and need no connected file. Kept apart from READ_ONLY_OPS / MUTATING_OPS,
 * which list the plugin's registered ops.
 */
export const SERVER_OPS = {
  save_recipe: "write",
  delete_recipe: "write",
  list_recipes: "read",
} as const;

export type ServerOpName = keyof typeof SERVER_OPS;

/** True when `name` is a daemon-side op (own keys only: never `constructor` etc.). */
export function isServerOp(name: string): name is ServerOpName {
  return Object.prototype.hasOwnProperty.call(SERVER_OPS, name);
}
