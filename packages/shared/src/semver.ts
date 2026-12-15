// Version ordering shared by the server (doctor, bridge refresh, setup) and the
// plugin's update screen.

/** True for a plain semver version (`1.2.3`, `1.0.0-beta.6`), not a placeholder. */
export function isSemver(v: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(v);
}

function parts(v: string): number[] {
  return v
    .split("-")[0]
    .split(".")
    .map((x) => Number(x) || 0);
}

export function majorOf(v: string): number {
  return parts(v)[0] ?? 0;
}

function prereleaseOf(v: string): string[] | null {
  const i = v.indexOf("-");
  return i < 0
    ? null
    : v
        .slice(i + 1)
        .split("+")[0]
        .split(".");
}

/** Semver precedence: a prerelease sorts below its release; prerelease ids compare per semver. */
export function olderThan(a: string, b: string): boolean {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y;
  }
  const ra = prereleaseOf(a);
  const rb = prereleaseOf(b);
  if (!ra && !rb) return false;
  if (!ra) return false;
  if (!rb) return true;
  for (let i = 0; i < Math.max(ra.length, rb.length); i++) {
    const x = ra[i];
    const y = rb[i];
    if (x === undefined) return true;
    if (y === undefined) return false;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) < Number(y);
    if (nx !== ny) return nx;
    return x < y;
  }
  return false;
}
