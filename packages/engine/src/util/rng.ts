/** Mulberry32 PRNG with optional state snapshot for run resume. */
export type RngFn = (() => number) & { getState: () => number };

/** Mulberry32 seeded PRNG — deterministic, inject into EvolutionContext. */
export function createRng(seed: number): RngFn {
  let t = seed >>> 0;
  const rng = (() => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  }) as RngFn;
  rng.getState = () => t;
  return rng;
}

export function uuid(rng: () => number): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i++) {
    if (i === 8 || i === 12 || i === 16 || i === 20) out += '-';
    out += hex[Math.floor(rng() * 16)]!;
  }
  return out;
}

export function pick<T>(arr: T[], rng: () => number): T {
  if (arr.length === 0) throw new Error('pick: empty array');
  return arr[Math.floor(rng() * arr.length)]!;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
