// The JSON import is inlined by tsup, so every bundle entry (dist/index.js,
// dist/cli/index.js) sees the same version without a runtime path lookup.
import pkg from "../package.json" with { type: "json" };

/**
 * The running package's version. `PLUGINOS_PACKAGE_VERSION_OVERRIDE` is a
 * TEST HOOK ONLY (it lets tests impersonate other releases, e.g. for
 * handover); it is read on every call so tests can stub it per case.
 */
export function getPackageVersion(): string {
  const override = process.env.PLUGINOS_PACKAGE_VERSION_OVERRIDE;
  return override && override.length > 0 ? override : pkg.version;
}
