import { decode } from '../encodings/decode.js';
import type { Genotype, RigidBodyGraph, RigidPart } from '../types.js';

/**
 * What a body looks like, measured from its resting shape. Nothing here depends on how the
 * creature moves or scores, so practice never changes it.
 */
export interface BodyTraits {
  /**
   * Limbs in mirrored pairs, in a ring around the body, in some other arrangement, or none.
   * CPPN bodies are heaps of blocks without limbs to speak of.
   */
  layout: 'none' | 'pairs' | 'ring' | 'uneven' | 'blocks';
  /** Number of limbs, or of blocks. */
  limbs: number;
  /** Length of the whole body over its next-widest extent (1 = as wide as long). */
  slenderness: number;
}

type Vec = [number, number, number];

/** Spread of the body's volume along its two longest principal axes, as a ratio. */
function slendernessOf(parts: RigidPart[]): number {
  const mean: Vec = [0, 0, 0];
  let total = 0;
  for (const p of parts) {
    const v = p.dimensions[0] * p.dimensions[1] * p.dimensions[2];
    total += v;
    for (let i = 0; i < 3; i++) mean[i]! += v * p.position[i]!;
  }
  for (let i = 0; i < 3; i++) mean[i]! /= total;

  const m = [0, 0, 0, 0, 0, 0]; // xx yy zz xy xz yz
  for (const p of parts) {
    const v = (p.dimensions[0] * p.dimensions[1] * p.dimensions[2]) / total;
    const [x, y, z, w] = p.rotation;
    const axes: Vec[] = [
      [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
      [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
      [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
    ];
    const add = (a: Vec, scale: number) => {
      m[0]! += scale * a[0] * a[0];
      m[1]! += scale * a[1] * a[1];
      m[2]! += scale * a[2] * a[2];
      m[3]! += scale * a[0] * a[1];
      m[4]! += scale * a[0] * a[2];
      m[5]! += scale * a[1] * a[2];
    };
    add([p.position[0] - mean[0], p.position[1] - mean[1], p.position[2] - mean[2]], v);
    axes.forEach((a, i) => add(a, (v * p.dimensions[i]! ** 2) / 12));
  }

  // Eigenvalues of a symmetric 3x3 matrix, in closed form
  const [xx, yy, zz, xy, xz, yz] = m as [number, number, number, number, number, number];
  const q = (xx + yy + zz) / 3;
  const r = Math.sqrt(((xx - q) ** 2 + (yy - q) ** 2 + (zz - q) ** 2 + 2 * (xy * xy + xz * xz + yz * yz)) / 6);
  if (r < 1e-9) return 1;
  const [a, b, c] = [(xx - q) / r, (yy - q) / r, (zz - q) / r];
  const [d, e, f] = [xy / r, xz / r, yz / r];
  const half = (a * (b * c - f * f) - d * (d * c - f * e) + e * (d * f - b * e)) / 2;
  const angle = Math.acos(Math.max(-1, Math.min(1, half))) / 3;
  const longest = q + 2 * r * Math.cos(angle);
  const shortest = q + 2 * r * Math.cos(angle + (2 * Math.PI) / 3);
  const middle = 3 * q - longest - shortest;
  return Math.sqrt(longest / Math.max(1e-9, middle));
}

/** Grown bodies say which part belongs to which limb. */
function grownLimbs(parts: RigidPart[]): Pick<BodyTraits, 'layout' | 'limbs'> {
  const paired = new Set<string>();
  const ringed = new Set<string>();
  for (const { anatomy } of parts) {
    if (anatomy?.limb === undefined) continue;
    (anatomy.side === 0 ? ringed : paired).add(`${anatomy.limb}:${anatomy.copy}`);
  }
  const limbs = paired.size + ringed.size;
  if (limbs === 0) return { layout: 'none', limbs };
  return { layout: ringed.size > paired.size ? 'ring' : 'pairs', limbs };
}

/** Elsewhere a limb is any chain of parts that ends freely; a single chain is all body. */
function chainLimbs({ parts, rootId }: RigidBodyGraph): Pick<BodyTraits, 'layout' | 'limbs'> {
  const parents = new Set(parts.map((p) => p.parentId));
  const ends = parts.filter((p) => p.id !== rootId && !parents.has(p.id));
  if (ends.length <= 1) return { layout: 'none', limbs: 0 };
  const centre = parts.find((p) => p.id === rootId)!.position;
  const at = ends.map((p) => p.position.map((v, i) => v - centre[i]!) as Vec);
  // Mirrored across the body's X or Z: each free end needs one opposite it
  const mirrored = [0, 2].some((axis) => {
    const matched = at.filter((a) =>
      at.some((b) => a.every((v, i) => Math.abs(b[i]! - (i === axis ? -v : v)) < 0.08)),
    );
    return matched.length >= at.length * 0.75 && at.some((a) => Math.abs(a[axis]!) > 0.08);
  });
  return { layout: mirrored ? 'pairs' : 'uneven', limbs: ends.length };
}

export function bodyTraits(genotype: Genotype): BodyTraits {
  const { bodyPlan } = decode(genotype);
  const slenderness = slendernessOf(bodyPlan.parts);
  if (genotype.encoding === 'cppn') return { layout: 'blocks', limbs: bodyPlan.parts.length, slenderness };
  const limbs = genotype.encoding === 'developmental' ? grownLimbs(bodyPlan.parts) : chainLimbs(bodyPlan);
  return { ...limbs, slenderness };
}
