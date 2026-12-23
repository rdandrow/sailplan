// One-sided 95%: every claim here is in one direction ("no more than X worse").
export const Z95 = 1.6449;

export function wilson(passed: number, n: number, z = Z95): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = passed / n;
  const z2 = z * z;
  const mid = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { low: Math.max(0, mid - half), high: Math.min(1, mid + half) };
}

// The difference in pass rate between two setups that did the same tasks (a minus b).
// Newcombe's score interval for paired proportions (1998, method 10). Unlike a
// bootstrap it keeps a sensible width when every task agrees: five ties out of five
// must not look like proof that two setups are equal.
export function pairedDifference(
  pairs: readonly (readonly [a: boolean, b: boolean])[],
  z = Z95,
): { n: number; diff: number; low: number; high: number } {
  const n = pairs.length;
  if (n === 0) return { n, diff: 0, low: -1, high: 1 };
  let both = 0, onlyA = 0, onlyB = 0, neither = 0;
  for (const [a, b] of pairs) {
    if (a && b) both++;
    else if (a) onlyA++;
    else if (b) onlyB++;
    else neither++;
  }
  const pa = (both + onlyA) / n;
  const pb = (both + onlyB) / n;
  const wa = wilson(both + onlyA, n, z);
  const wb = wilson(both + onlyB, n, z);
  const denominator = Math.sqrt((both + onlyA) * (onlyB + neither) * (both + onlyB) * (onlyA + neither));
  const cross = both * neither - onlyA * onlyB;
  const numerator = cross > 0 ? Math.max(cross - n / 2, 0) : cross;
  const phi = denominator === 0 ? 0 : numerator / denominator;
  const spread = (x: number, y: number) => Math.sqrt(Math.max(0, x * x - 2 * phi * x * y + y * y));
  const diff = pa - pb;
  return {
    n,
    diff,
    low: Math.max(-1, diff - spread(pa - wa.low, wb.high - pb)),
    high: Math.min(1, diff + spread(wa.high - pa, pb - wb.low)),
  };
}

// How likely a split at least this uneven is when neither setup is better: McNemar's exact
// test, on the tasks only one of the two solved. Both directions count.
export function signTest(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  // Added up from logarithms: 0.5 ** n is 0 in floating point once n passes 1074.
  let log = -n * Math.LN2, tail = 0;
  for (let k = 0; k <= Math.min(onlyA, onlyB); k++) {
    tail += Math.exp(log);
    log += Math.log((n - k) / (k + 1));
  }
  return Math.min(1, 2 * tail);
}

// The z that a normal variable passes with probability p, for p up to 0.5.
export function upperZ(p: number): number {
  const above = (x: number) => {
    let term = x, sum = x;
    for (let k = 3; term > 1e-17; k += 2) sum += term *= (x * x) / k;
    return 0.5 - (sum * Math.exp((-x * x) / 2)) / Math.sqrt(2 * Math.PI);
  };
  let low = 0, high = 8;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (above(mid) > p) low = mid; else high = mid;
  }
  return low;
}

// Holm's correction for several tests at once: the smallest p-value has to pass
// alpha / m, the next alpha / (m - 1), and so on, stopping at the first that doesn't.
// The chance of any false result among them stays at alpha. level: what each was held to.
export function holm(ps: readonly number[], alpha: number): { rejected: boolean; level: number }[] {
  const out: { rejected: boolean; level: number }[] = new Array(ps.length);
  let failedAt: number | null = null;
  ps.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p).forEach(({ p, i }, rank) => {
    const level = failedAt ?? alpha / (ps.length - rank);
    if (failedAt === null && p > level) failedAt = level;
    out[i] = { rejected: failedAt === null, level };
  });
  return out;
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

// A small seeded generator (mulberry32), so simulations repeat exactly.
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
