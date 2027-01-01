import {
  addVec3,
  capsuleRadius,
  quatInverse,
  rotateVec,
  subVec3,
  type Quat,
  type Vec3,
} from '../kinematics/bodyKinematics.js';
import type { Phenotype, RigidPart } from '../types.js';
import { clamp, lerp } from '../util/rng.js';
import type { LookGenes } from './look.js';

/**
 * Turns a body of separate physics parts into one smooth skin.
 *
 * In the resting pose every part is a rounded cone. Their distance fields are blended where
 * parts are joined, the surface of the blend is meshed once, and each vertex is tied to the
 * parts near it. Moving the skin is then just a matter of moving the parts.
 */
export interface Skin {
  /** Physics part behind each bone index, and where it rests. */
  bones: string[];
  restPositions: Vec3[];
  restRotations: Quat[];
  flesh: FleshMesh;
  /** Fins and paddles: thin sheets, drawn with a different material. */
  membranes: SheetMesh;
  claws: SheetMesh;
  eyes: Eye[];
  /** Typical radius of the trunk (m), which markings are scaled to. */
  girth: number;
  /** Size of a mesh cell (m). */
  cell: number;
}

export interface BoundMesh {
  positions: Float32Array;
  normals: Float32Array;
  index: Uint32Array;
  /** Four bones and their shares for every vertex. */
  skinIndex: Uint16Array;
  skinWeight: Float32Array;
}

export interface FleshMesh extends BoundMesh {
  /** Resting position folded onto one side or arm, so markings match on every copy. */
  rest: Float32Array;
  /**
   * Where a vertex is on the body: metres along the trunk, angle from the back (0) to the
   * belly (1), metres out along a limb, and that as a share of the limb's length.
   */
  place: Float32Array;
  /** How much a vertex belongs to a limb (1) rather than the trunk (0). */
  limbness: Float32Array;
}

export interface SheetMesh extends BoundMesh {
  /** Across (-1 to 1) and along (0 = root, 1 = tip). */
  uv: Float32Array;
}

export interface Eye {
  bone: number;
  /** Centre and outward direction in the part's own frame. */
  position: Vec3;
  direction: Vec3;
  radius: number;
}

/** A rounded cone or box belonging to one part. */
interface Shape {
  part: number;
  kind: 'cone' | 'box';
  a: Vec3;
  /** From a to b, and its squared length. */
  ab: Vec3;
  len2: number;
  ra: number;
  rb: number;
  /** Extra thickness halfway along, like a muscle. */
  swell: number;
  /** Boxes only. */
  half: Vec3;
  inverse: Quat;
}

interface PartInfo {
  part: RigidPart;
  parent: number;
  children: number[];
  shapes: Shape[];
  radius: number;
  /** How widely it blends into its parent (m). */
  blend: number;
  trunk: boolean;
  /** Metres from the trunk (or head) to where this part starts, and its length. */
  from: number;
  length: number;
  /** Length of the whole limb. */
  reach: number;
  /** Spread of its influence on the skin near a joint (m). */
  soft: number;
}

const MEMBRANE_RAYS = 7;
const TARGET_VERTICES = 20_000;
const FAR = 1e3;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(...a) || 1));
const smoothstep = (lo: number, hi: number, v: number) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

function shapeDistance(s: Shape, x: number, y: number, z: number): number {
  const px = x - s.a[0];
  const py = y - s.a[1];
  const pz = z - s.a[2];
  if (s.kind === 'box') {
    const q = rotateVec(s.inverse, [px, py, pz]);
    const dx = Math.abs(q[0]) - s.half[0] + s.ra;
    const dy = Math.abs(q[1]) - s.half[1] + s.ra;
    const dz = Math.abs(q[2]) - s.half[2] + s.ra;
    const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0));
    return outside + Math.min(Math.max(dx, dy, dz), 0) - s.ra;
  }
  let t = (px * s.ab[0] + py * s.ab[1] + pz * s.ab[2]) / s.len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - s.ab[0] * t;
  const dy = py - s.ab[1] * t;
  const dz = pz - s.ab[2] * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - (s.ra + (s.rb - s.ra) * t + s.swell * 4 * t * (1 - t));
}

/** Smooth minimum: a fillet about `k` wide where two surfaces meet. */
function smin(a: number, b: number, k: number): number {
  const h = k - Math.abs(a - b);
  if (h <= 0 || k <= 0) return a < b ? a : b;
  return (a < b ? a : b) - (h * h) / (4 * k);
}

/** End of a part where it starts (local +Y) or finishes (local -Y), `inset` short of its tip. */
function endOf(part: RigidPart, far: boolean, inset: number): Vec3 {
  const reach = part.dimensions[1] / 2 - inset;
  return addVec3(part.position, rotateVec(part.rotation, [0, far ? -reach : reach, 0]));
}

function cone(part: number, a: Vec3, b: Vec3, ra: number, rb: number, swell = 0): Shape {
  const ab = subVec3(b, a);
  return { part, kind: 'cone', a, ab, len2: Math.max(1e-10, dot(ab, ab)), ra, rb, swell, half: [0, 0, 0], inverse: [0, 0, 0, 1] };
}

const isFin = (p: RigidPart) => p.anatomy?.role === 'fin';
const isClaw = (p: RigidPart) => p.anatomy?.role === 'claw';

function describeParts(parts: RigidPart[]): PartInfo[] {
  const indexOf = new Map(parts.map((p, i) => [p.id, i]));
  const infos = parts.map((part, i): PartInfo => {
    const { anatomy } = part;
    const [w, h, d] = part.dimensions;
    const radius = part.shape === 'capsule' ? capsuleRadius(part.dimensions) : Math.min(w, h, d) / 2;
    return {
      part,
      parent: part.parentId === undefined ? -1 : (indexOf.get(part.parentId) ?? -1),
      children: [],
      shapes: [],
      radius: anatomy && !isFin(part) ? (anatomy.startRadius + anatomy.endRadius) / 2 : radius,
      blend: 0,
      trunk: anatomy ? anatomy.limb === undefined : i === 0,
      from: 0,
      length: h,
      reach: h,
      soft: 0,
    };
  });
  infos.forEach((info, i) => {
    if (info.parent >= 0) infos[info.parent]!.children.push(i);
  });
  // Parents come before children in every encoding, but do not rely on it
  const depth = (i: number): number => (infos[i]!.parent < 0 ? 0 : 1 + depth(infos[i]!.parent));
  const order = infos.map((_, i) => i).sort((a, b) => depth(a) - depth(b));
  for (const i of order) {
    const info = infos[i]!;
    const parent = infos[info.parent];
    if (parent && !info.trunk && !parent.trunk) info.from = parent.from + parent.length;
  }
  for (const i of [...order].reverse()) {
    const info = infos[i]!;
    info.reach = Math.max(info.from + info.length, ...info.children.map((c) => (infos[c]!.trunk ? 0 : infos[c]!.reach)));
  }
  for (const i of order) {
    const info = infos[i]!;
    const parent = infos[info.parent];
    if (parent && !parent.trunk) info.reach = Math.max(info.reach, parent.reach);
    const thin = parent ? Math.min(info.radius, parent.radius) : info.radius;
    const sameLine = parent !== undefined && parent.trunk === info.trunk && info.part.anatomy !== undefined;
    // Parts in a line already share a radius where they meet; a limb leaving the body needs a fillet
    info.blend = thin * (sameLine ? 0.35 : 1.3);
    info.soft = Math.max(0.006, thin * 0.45);
  }
  addShapes(infos);
  return infos;
}

function addShapes(infos: PartInfo[]): void {
  infos.forEach((info, i) => {
    const { part } = info;
    const { anatomy, joint } = part;
    if (!anatomy) {
      if (part.shape === 'box') {
        const half = scale(part.dimensions, 0.5);
        const round = Math.min(...half) * 0.95;
        const shape = cone(i, part.position, part.position, round, round);
        info.shapes.push({ ...shape, kind: 'box', half, inverse: quatInverse(part.rotation) });
      } else {
        const r = capsuleRadius(part.dimensions);
        info.shapes.push(cone(i, endOf(part, false, r), endOf(part, true, r), r, r));
      }
      return;
    }
    const { startRadius: ra, endRadius: rb, role } = anatomy;
    if (role === 'fin') {
      const parent = infos[info.parent];
      if (!parent || isFin(parent.part)) return;
      // A fleshy root that tapers away into the membrane
      const r = Math.min(ra, parent.part.anatomy?.endRadius ?? ra) * 0.95;
      const root = endOf(part, false, 0);
      const down = rotateVec(part.rotation, [0, -1, 0]);
      const long = Math.min(part.dimensions[1] * 0.75, r * 3.5);
      info.radius = r * 0.7;
      info.blend = r * 0.8;
      info.soft = Math.max(0.006, r * 0.4);
      info.shapes.push(cone(i, addVec3(root, scale(down, -r * 0.3)), addVec3(root, scale(down, long)), r, Math.max(0.008, r * 0.25)));
      return;
    }
    if (role === 'claw') {
      // The knuckle a claw grows out of
      const base = endOf(part, false, ra);
      const down = rotateVec(part.rotation, [0, -1, 0]);
      info.shapes.push(cone(i, base, addVec3(base, scale(down, ra * 0.9)), ra * 1.1, ra * 0.9));
      return;
    }
    const last = info.children.length === 0;
    // Reach all the way to the hinges, so the tube does not pinch between two rounded ends
    let a = endOf(part, false, ra);
    if (joint && anatomy.segment > 0) a = part.parentId && hingeIsNear(joint.anchor, a, ra) ? joint.anchor : a;
    const pointed = role === 'tentacle' && last;
    // Legs narrow toward the foot, unless something grows from the end
    const foot = role === 'limb' && last;
    const tip = pointed ? Math.max(0.006, rb * 0.3) : foot ? Math.max(0.01, rb * 0.6) : rb;
    const b = endOf(part, true, tip);
    const limb = anatomy.limb !== undefined;
    info.shapes.push(cone(i, a, b, ra, tip, limb && !pointed ? Math.min(ra, rb) * 0.1 : 0));
  });
  addTrunkEnds(infos);
}

function hingeIsNear(hinge: Vec3, end: Vec3, r: number): boolean {
  return Math.hypot(...subVec3(hinge, end)) < r * 1.2;
}

/** The trunk of a lying body, head first. Empty for round bodies and ones without anatomy. */
function lyingTrunk(infos: PartInfo[]): PartInfo[] {
  const trunk = infos.filter((p) => p.part.anatomy && p.trunk && !isFin(p.part));
  trunk.sort((a, b) => a.part.anatomy!.segment - b.part.anatomy!.segment);
  const first = trunk[0];
  if (!first) return [];
  const lengthwise = rotateVec(first.part.rotation, [0, 1, 0]);
  return Math.abs(lengthwise[0]) > 0.6 ? trunk : [];
}

/** Ends of a trunk part toward the head and the tail, with their radii. */
function trunkEnds(info: PartInfo): { fore: Vec3; aft: Vec3; rFore: number; rAft: number } {
  const { part } = info;
  const { startRadius, endRadius } = part.anatomy!;
  const startsAhead = rotateVec(part.rotation, [0, 1, 0])[0] > 0;
  const start = endOf(part, false, startRadius);
  const end = endOf(part, true, endRadius);
  return startsAhead
    ? { fore: start, aft: end, rFore: startRadius, rAft: endRadius }
    : { fore: end, aft: start, rFore: endRadius, rAft: startRadius };
}

/** A snout on the head, and a tapering end where there is no tail fin or crown of limbs. */
function addTrunkEnds(infos: PartInfo[]): void {
  const trunk = lyingTrunk(infos);
  if (trunk.length === 0) return;
  const head = trunk[0]!;
  const tail = trunk[trunk.length - 1]!;
  const crowned = (info: PartInfo) =>
    info.children.some((c) => {
      const a = infos[c]!.part.anatomy!;
      return a.role === 'fin' ? a.limb === undefined : a.limb !== undefined && a.side === 0;
    });
  const h = trunkEnds(head);
  const at = infos.indexOf(head);
  if (!crowned(head) || head === tail) {
    const ahead = unit(subVec3(h.fore, h.aft));
    head.shapes.push(cone(at, h.fore, addVec3(h.fore, scale(ahead, h.rFore * 0.55)), h.rFore, h.rFore * 0.68));
  }
  if (!crowned(tail)) {
    const t = trunkEnds(tail);
    const back = unit(subVec3(t.aft, t.fore));
    const end = addVec3(t.aft, scale(back, t.rAft * 2.3));
    tail.shapes.push(cone(infos.indexOf(tail), t.aft, end, t.rAft, t.rAft * 0.14, t.rAft * 0.1));
  }
}

const RELATED = 0;
const APART = 1;
const SIBLINGS = 2;

/** The blended body, and how near each part is to a point of it. */
class Field {
  readonly distances: Float64Array;
  /** How each pair may touch: joined, strangers, or both hanging from the same part. */
  private readonly relation: Uint8Array;
  private readonly all: number[];

  constructor(
    readonly infos: PartInfo[],
    private readonly cell: number,
  ) {
    const n = infos.length;
    this.distances = new Float64Array(n).fill(FAR);
    this.relation = new Uint8Array(n * n);
    this.all = infos.map((_, i) => i).filter((i) => infos[i]!.shapes.length > 0);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) this.relation[i * n + j] = this.relate(i, j);
  }

  private relate(i: number, j: number): number {
    const [a, b] = [this.infos[i]!, this.infos[j]!];
    // Parts of creatures without anatomy are meant to touch, e.g. the blocks of a CPPN body
    if (i === j || !a.part.anatomy || !b.part.anatomy || (a.trunk && b.trunk)) return RELATED;
    if (a.parent === j || b.parent === i) return RELATED;
    if (a.parent === b.parent) return SIBLINGS;
    const rooted = (limb: PartInfo, other: PartInfo) => other.trunk && this.infos[limb.parent]?.trunk === true;
    if (rooted(a, b) || rooted(b, a)) return RELATED;
    const grandparent = (x: PartInfo) => this.infos[x.parent]?.parent ?? -1;
    if (grandparent(a) === j || grandparent(b) === i) return RELATED;
    return APART;
  }

  /** Parts whose surface could pass within `reach` of a point. */
  near(x: number, y: number, z: number, reach: number): number[] {
    return this.all.filter((i) => this.measure(i, x, y, z) < reach);
  }

  private measure(i: number, x: number, y: number, z: number): number {
    const { shapes, radius } = this.infos[i]!;
    let d = shapeDistance(shapes[0]!, x, y, z);
    for (let s = 1; s < shapes.length; s++) d = smin(d, shapeDistance(shapes[s]!, x, y, z), radius * 0.35);
    return d;
  }

  /** Signed distance to the skin; leaves each part's own distance in `distances`. */
  at(x: number, y: number, z: number, near: number[] = this.all): number {
    const { distances: D, infos } = this;
    const n = infos.length;
    let owner = -1;
    let nearest = FAR;
    for (const i of near) {
      const d = (D[i] = this.measure(i, x, y, z));
      if (d < nearest) {
        nearest = d;
        owner = i;
      }
    }
    if (owner < 0) return FAR;
    let f = nearest;
    for (const i of near) {
      const info = infos[i]!;
      if (D[i]! > nearest + 0.15) continue;
      // Around each part, blend in the parts joined to it, and those less the farther out they are
      let star = D[i]!;
      if (info.parent >= 0) star = smin(star, D[info.parent]!, info.blend);
      for (const c of info.children) {
        const k = infos[c]!.blend;
        star = smin(star, D[c]!, k * clamp(1.15 - D[i]! / (1.5 * k), 0, 1));
      }
      if (star < f) f = star;
    }
    // Keep limbs that only happen to rest close together from growing into one
    const gap = 1.8 * this.cell;
    for (const j of near) {
      const relation = this.relation[owner * n + j]!;
      const closeness = D[j]! - nearest;
      if (relation === RELATED || closeness > gap) continue;
      let g = gap;
      if (relation === SIBLINGS) {
        const stem = infos[infos[j]!.parent]!;
        g *= clamp(D[infos[j]!.parent]! / (0.6 * Math.min(stem.radius, infos[j]!.radius)) - 0.5, 0, 1);
      }
      f = Math.max(f, 0.6 * (g - closeness));
    }
    return f;
  }

  /** Forget the parts looked at, so they do not count as near somewhere else. */
  forget(near: number[]): void {
    for (const i of near) this.distances[i] = FAR;
  }

  gradient(p: Vec3, near: number[]): Vec3 {
    const e = this.cell * 0.15;
    const a = this.at(p[0] + e, p[1] - e, p[2] - e, near);
    const b = this.at(p[0] - e, p[1] - e, p[2] + e, near);
    const c = this.at(p[0] - e, p[1] + e, p[2] - e, near);
    const d = this.at(p[0] + e, p[1] + e, p[2] + e, near);
    return [(a - b - c + d) / (4 * e), (-a - b + c + d) / (4 * e), (-a + b - c + d) / (4 * e)];
  }

  /** Shares of the parts that carry a point, from the distances of the last `at`. */
  weigh(near: number[], out: Float32Array, offset: number): void {
    const { distances: D, infos } = this;
    let owner = near[0]!;
    for (const i of near) if (D[i]! < D[owner]!) owner = i;
    let total = 0;
    for (const i of near) {
      const info = infos[i]!;
      const o = infos[owner]!;
      let share = 1;
      let soft = info.soft;
      if (i !== owner) {
        if (info.parent === owner) share = 1;
        else if (o.parent === i) soft = o.soft;
        else if (o.parent >= 0 && (info.parent === o.parent || infos[o.parent]!.parent === i)) {
          share = clamp(1 - D[o.parent]! / o.soft, 0, 1);
        } else if (info.parent >= 0 && infos[info.parent]!.parent === owner) {
          share = clamp(1 - D[info.parent]! / info.soft, 0, 1);
        } else share = 0;
      }
      const w = share * Math.exp(-(D[i]! - D[owner]!) / soft);
      if (w < 0.01) continue;
      out[offset + i] = w;
      total += w;
    }
    for (const i of near) out[offset + i]! /= total;
  }
}

const BLOCK = 8;

interface RawMesh {
  positions: number[];
  index: number[];
  near: number[][];
}

/** Surface nets over only those blocks of a grid that the skin passes through. */
function meshField(field: Field, lo: Vec3, hi: Vec3, cell: number): RawMesh {
  const counts = [0, 1, 2].map((a) => Math.ceil((hi[a]! - lo[a]!) / (cell * BLOCK)));
  const S = BLOCK + 1;
  const stride = [1, S, S * S];
  const samples = new Float32Array(S * S * S);
  const positions: number[] = [];
  const index: number[] = [];
  const nearOf: number[][] = [];
  const vertexAt = new Map<number, number>();
  const NX = counts[0]! * BLOCK + 2;
  const NY = counts[1]! * BLOCK + 2;
  const key = (i: number, j: number, k: number) => i + NX * (j + NY * k);
  /** Grid edges the surface crosses, which become faces once every cell has its vertex. */
  const crossings: number[] = [];
  const halfDiagonal = (Math.sqrt(3) / 2) * BLOCK * cell;

  for (let bz = 0; bz < counts[2]!; bz++) {
    for (let by = 0; by < counts[1]!; by++) {
      for (let bx = 0; bx < counts[0]!; bx++) {
        const origin: Vec3 = [lo[0] + bx * BLOCK * cell, lo[1] + by * BLOCK * cell, lo[2] + bz * BLOCK * cell];
        const mid = (BLOCK * cell) / 2;
        const near = field.near(origin[0] + mid, origin[1] + mid, origin[2] + mid, halfDiagonal + 0.06);
        if (near.length === 0) continue;
        let inside = 0;
        for (let k = 0, at = 0; k < S; k++) {
          for (let j = 0; j < S; j++) {
            for (let i = 0; i < S; i++, at++) {
              const v = field.at(origin[0] + i * cell, origin[1] + j * cell, origin[2] + k * cell, near);
              samples[at] = v;
              if (v < 0) inside++;
            }
          }
        }
        if (inside === 0 || inside === S * S * S) {
          field.forget(near);
          continue;
        }
        for (let k = 0; k < BLOCK; k++) {
          for (let j = 0; j < BLOCK; j++) {
            for (let i = 0; i < BLOCK; i++) {
              const base = i + S * (j + S * k);
              const at: Vec3 = [0, 0, 0];
              let cuts = 0;
              for (let axis = 0; axis < 3; axis++) {
                const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
                for (let corner = 0; corner < 4; corner++) {
                  const du = corner & 1;
                  const dv = corner >> 1;
                  const p = base + du * stride[u]! + dv * stride[v]!;
                  const a = samples[p]!;
                  const b = samples[p + stride[axis]!]!;
                  if (a < 0 === b < 0) continue;
                  at[axis]! += a / (a - b);
                  at[u]! += du;
                  at[v]! += dv;
                  cuts++;
                }
                const a = samples[base]!;
                const b = samples[base + stride[axis]!]!;
                if (a < 0 !== b < 0) {
                  crossings.push(bx * BLOCK + i, by * BLOCK + j, bz * BLOCK + k, axis, a < 0 ? 1 : 0);
                }
              }
              if (cuts === 0) continue;
              vertexAt.set(key(bx * BLOCK + i, by * BLOCK + j, bz * BLOCK + k), positions.length / 3);
              positions.push(
                origin[0] + (i + at[0] / cuts) * cell,
                origin[1] + (j + at[1] / cuts) * cell,
                origin[2] + (k + at[2] / cuts) * cell,
              );
              nearOf.push(near);
            }
          }
        }
        field.forget(near);
      }
    }
  }

  const step: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let c = 0; c < crossings.length; c += 5) {
    const [i, j, k, axis, outward] = crossings.slice(c, c + 5) as [number, number, number, number, number];
    const u = step[(axis + 1) % 3]!;
    const v = step[(axis + 2) % 3]!;
    const cellAt = (du: number, dv: number) =>
      vertexAt.get(key(i - du * u[0] - dv * v[0], j - du * u[1] - dv * v[1], k - du * u[2] - dv * v[2]));
    const [a, b, d, e] = [cellAt(0, 0), cellAt(1, 0), cellAt(1, 1), cellAt(0, 1)];
    if (a === undefined || b === undefined || d === undefined || e === undefined) continue;
    if (outward) index.push(a, b, d, a, d, e);
    else index.push(a, d, b, a, e, d);
  }
  return { positions, index, near: nearOf };
}

/** Spread every vertex's bone shares over its neighbours, so bends are gradual. */
function smoothWeights(weights: Float32Array, bones: number, index: number[], rounds: number): void {
  const count = weights.length / bones;
  const sums = new Float32Array(weights.length);
  const touching = new Uint16Array(count);
  for (let r = 0; r < rounds; r++) {
    sums.set(weights);
    touching.fill(1);
    for (let t = 0; t < index.length; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = index[t + e]!;
        const b = index[t + ((e + 1) % 3)]!;
        touching[a]!++;
        for (let k = 0; k < bones; k++) sums[a * bones + k]! += weights[b * bones + k]!;
      }
    }
    for (let v = 0; v < count; v++) {
      for (let k = 0; k < bones; k++) weights[v * bones + k] = sums[v * bones + k]! / touching[v]!;
    }
  }
}

/** Keep each vertex's four strongest bones. */
function strongest(weights: Float32Array, bones: number): Pick<BoundMesh, 'skinIndex' | 'skinWeight'> {
  const count = weights.length / bones;
  const skinIndex = new Uint16Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  for (let v = 0; v < count; v++) {
    let total = 0;
    for (let slot = 0; slot < 4; slot++) {
      let best = -1;
      let most = 0;
      for (let k = 0; k < bones; k++) {
        if (weights[v * bones + k]! > most) {
          most = weights[v * bones + k]!;
          best = k;
        }
      }
      if (best < 0) break;
      weights[v * bones + best] = 0;
      skinIndex[v * 4 + slot] = best;
      skinWeight[v * 4 + slot] = most;
      total += most;
    }
    for (let slot = 0; slot < 4; slot++) skinWeight[v * 4 + slot]! /= total;
  }
  return { skinIndex, skinWeight };
}

function buildFlesh(infos: PartInfo[], cell: number): FleshMesh {
  const field = new Field(infos, cell);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { shapes } of infos) {
    for (const s of shapes) {
      for (const end of [s.a, addVec3(s.a, s.ab)]) {
        for (let a = 0; a < 3; a++) {
          const r = s.kind === 'box' ? Math.hypot(...s.half) : Math.max(s.ra, s.rb) * 1.3;
          lo[a] = Math.min(lo[a]!, end[a]! - r - 2 * cell);
          hi[a] = Math.max(hi[a]!, end[a]! + r + 2 * cell);
        }
      }
    }
  }
  const raw = meshField(field, lo, hi, cell);
  const count = raw.positions.length / 3;
  const bones = infos.length;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const weights = new Float32Array(count * bones);
  const rest = new Float32Array(count * 3);
  const place = new Float32Array(count * 4);
  const limbness = new Float32Array(count);
  const locate = placer(infos);

  for (let v = 0; v < count; v++) {
    let p: Vec3 = [raw.positions[v * 3]!, raw.positions[v * 3 + 1]!, raw.positions[v * 3 + 2]!];
    const near = raw.near[v]!;
    const start = p;
    // Slide onto the true surface, which the grid only approximates
    for (let i = 0; i < 2; i++) {
      const g = field.gradient(p, near);
      const f = field.at(p[0], p[1], p[2], near);
      const move = clamp(-f / Math.max(0.3, dot(g, g)), -0.6 * cell, 0.6 * cell);
      p = addVec3(p, scale(g, move));
    }
    if (Math.hypot(...subVec3(p, start)) > cell) p = start;
    const normal = unit(field.gradient(p, near));
    field.at(p[0], p[1], p[2], near);
    field.weigh(near, weights, v * bones);
    positions.set(p, v * 3);
    normals.set(normal, v * 3);
    field.forget(near);
  }
  smoothWeights(weights, bones, raw.index, 3);
  for (let v = 0; v < count; v++) {
    for (let k = 0; k < bones; k++) if (!infos[k]!.trunk) limbness[v]! += weights[v * bones + k]!;
    const where = locate([positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!], weights, v * bones);
    rest.set(where.rest, v * 3);
    place.set(where.place, v * 4);
  }
  return { positions, normals, index: Uint32Array.from(raw.index), rest, place, limbness, ...strongest(weights, bones) };
}

interface Place {
  rest: Vec3;
  place: [number, number, number, number];
}

/** Works out where on the body a point of the skin is, for markings that follow the body. */
function placer(infos: PartInfo[]): (p: Vec3, weights: Float32Array, offset: number) => Place {
  const trunk = lyingTrunk(infos);
  const anatomical = infos[0]!.part.anatomy !== undefined;
  const standing = anatomical && trunk.length === 0;
  const arms = Math.max(3, new Set(infos.filter((p) => !p.trunk).map((p) => p.part.anatomy?.copy)).size);
  let run = 0;
  const line = trunk.map((info) => {
    const { fore, aft } = trunkEnds(info);
    const from = run;
    const ab = subVec3(aft, fore);
    run += Math.hypot(...ab);
    return { fore, ab, length: Math.hypot(...ab), from };
  });
  const centre = infos.find((p) => p.parent < 0)!.part.position;

  return (p, weights, offset) => {
    // Counted from the snout of a lying body; others have none, so start well past it
    let along = 10 - p[0];
    let axisPoint: Vec3 = [p[0], centre[1], centre[2]];
    let nearest = Infinity;
    for (const s of line) {
      const raw = dot(subVec3(p, s.fore), s.ab) / (s.length * s.length);
      const t = clamp(raw, 0, 1);
      const q = addVec3(s.fore, scale(s.ab, t));
      const d = Math.hypot(...subVec3(p, q));
      if (d < nearest) {
        nearest = d;
        // Past either end, keep counting so that bands do not stretch over the snout and tail
        const past = (s === line[0] && raw < 0) || (s === line[line.length - 1] && raw > 1) ? raw : t;
        along = s.from + past * s.length;
        axisPoint = q;
      }
    }
    const out = subVec3(p, axisPoint);
    let angle = Math.atan2(Math.abs(out[2]), out[1]) / Math.PI;
    let rest: Vec3 = [p[0], p[1], Math.abs(p[2])];
    if (standing) {
      const around = Math.atan2(p[2], p[0]);
      const wedge = (2 * Math.PI) / arms;
      const first = Math.PI / 2;
      const folded = Math.abs(around - first - wedge * Math.round((around - first) / wedge));
      const r = Math.hypot(p[0], p[2]);
      rest = [r * Math.cos(folded), p[1], r * Math.sin(folded)];
      along = 10 + centre[1] - p[1] + r;
      angle = smoothstep(-0.6, 0.6, (centre[1] - p[1]) / (Math.abs(p[1] - centre[1]) + r + 1e-6));
    }
    let outward = 0;
    let share = 0;
    let total = 0;
    infos.forEach((info, i) => {
      const w = weights[offset + i]!;
      if (w <= 0 || info.trunk) return;
      const start = endOf(info.part, false, 0);
      const down = rotateVec(info.part.rotation, [0, -1, 0]);
      const metres = info.from + clamp(dot(subVec3(p, start), down), 0, info.length);
      outward += w * metres;
      share += w * (metres / info.reach);
      total += w;
    });
    if (total > 0) {
      outward /= total;
      share /= total;
    }
    return { rest, place: [along, angle, outward, share] };
  };
}

class SheetBuilder {
  readonly positions: number[] = [];
  readonly index: number[] = [];
  readonly uv: number[] = [];
  readonly skinIndex: number[] = [];
  readonly skinWeight: number[] = [];

  /** A grid of points, `columns` wide, joined into a surface. */
  grid(columns: number, rows: number, closed: boolean, at: (c: number, r: number) => SheetPoint): void {
    const first = this.positions.length / 3;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const { position, uv, bones } = at(c, r);
        this.positions.push(...position);
        this.uv.push(...uv);
        for (let i = 0; i < 4; i++) {
          this.skinIndex.push(bones[i]?.[0] ?? 0);
          this.skinWeight.push(bones[i]?.[1] ?? 0);
        }
      }
    }
    for (let r = 0; r + 1 < rows; r++) {
      for (let c = 0; c < (closed ? columns : columns - 1); c++) {
        const a = first + r * columns + c;
        const b = first + r * columns + ((c + 1) % columns);
        this.index.push(a, b, a + columns, b, b + columns, a + columns);
      }
    }
  }

  build(): SheetMesh {
    const positions = Float32Array.from(this.positions);
    return {
      positions,
      normals: vertexNormals(positions, this.index),
      index: Uint32Array.from(this.index),
      uv: Float32Array.from(this.uv),
      skinIndex: Uint16Array.from(this.skinIndex),
      skinWeight: Float32Array.from(this.skinWeight),
    };
  }
}

interface SheetPoint {
  position: Vec3;
  uv: [number, number];
  bones: Array<[bone: number, share: number]>;
}

function vertexNormals(positions: Float32Array, index: number[]): Float32Array {
  const normals = new Float32Array(positions.length);
  const at = (i: number): Vec3 => [positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!];
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t]!, index[t + 1]!, index[t + 2]!];
    const n = cross(subVec3(at(b), at(a)), subVec3(at(c), at(a)));
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) normals[v * 3 + k]! += n[k]!;
  }
  for (let v = 0; v < normals.length; v += 3) {
    const n: Vec3 = [normals[v]!, normals[v + 1]!, normals[v + 2]!];
    normals.set(Math.hypot(...n) > 1e-12 ? unit(n) : [0, 1, 0], v);
  }
  return normals;
}

/** One sheet over each chain of fin sections, so a fin of several ripples as a whole. */
function buildMembranes(infos: PartInfo[]): SheetMesh {
  const sheet = new SheetBuilder();
  infos.forEach((root, rootIndex) => {
    const stem = infos[root.parent];
    if (!isFin(root.part) || !stem || isFin(stem.part)) return;
    const chain = [rootIndex];
    for (;;) {
      const next = infos[chain[chain.length - 1]!]!.children.find((c) => isFin(infos[c]!.part));
      if (next === undefined) break;
      chain.push(next);
    }
    const sections = chain.map((i) => infos[i]!.part);
    const lengths = sections.map((s) => s.dimensions[1]);
    const total = lengths.reduce((n, l) => n + l, 0);
    const isTail = root.trunk;
    const base = Math.min(root.part.anatomy!.startRadius, root.part.dimensions[0] * 0.4) * 0.9;
    const widest = Math.max(...sections.map((s) => s.dimensions[0])) / 2;
    const columns = 2 * MEMBRANE_RAYS + 1;
    const rows = 9 + 5 * sections.length;

    sheet.grid(columns, rows, false, (c, r) => {
      const u = (2 * c) / (columns - 1) - 1;
      const v = r / (rows - 1);
      // Outline: a tail spreads into two lobes, other fins end round, both scalloped between rays
      const scallop = 0.035 * v * Math.cos(Math.PI * c);
      const edge = (isTail ? 0.74 + 0.36 * Math.abs(u) ** 1.6 : 1.08 - 0.34 * Math.abs(u) ** 2.4) + scallop;
      const along = v * total * edge;
      const spread = isTail
        ? lerp(base, widest * 1.25, smoothstep(0, 1, v) ** 0.9)
        : lerp(base, widest * 1.12, Math.sin(Math.min(1, v * 1.5) * (Math.PI / 2))) * (1 - 0.18 * smoothstep(0.6, 1, v));
      let k = 0;
      let start = 0;
      while (k < sections.length - 1 && along > start + lengths[k]!) start += lengths[k++]!;
      const section = sections[k]!;
      // Slightly cupped, which catches the light better than a flat card
      const cup = (u * u - 0.4) * 0.12 * spread;
      const local: Vec3 = [u * spread, lengths[k]! / 2 - (along - start), cup];
      const position = addVec3(section.position, rotateVec(section.rotation, local));
      // Each joint bends the sheet over a stretch either side of it
      const soft = 0.35 * lengths[k]!;
      const before = 0.5 * (1 - smoothstep(0, soft, along - start));
      const after = k < sections.length - 1 ? 0.5 * smoothstep(lengths[k]! - soft, lengths[k]!, along - start) : 0;
      const previous = k === 0 ? root.parent : chain[k - 1]!;
      const bones: SheetPoint['bones'] = [[chain[k]!, 1 - before - after]];
      if (before > 0) bones.push([previous, before]);
      if (after > 0) bones.push([chain[k + 1]!, after]);
      return { position, uv: [u, v], bones };
    });
  });
  return sheet.build();
}

/** Curved horns in place of the straight claws of the physics, hooked toward one another. */
function buildClaws(infos: PartInfo[]): SheetMesh {
  const sheet = new SheetBuilder();
  const around = 10;
  const rows = 10;
  infos.forEach((info, i) => {
    const stem = infos[info.parent];
    if (!isClaw(info.part) || !stem) return;
    const { rotation, dimensions, anatomy } = info.part;
    const r0 = anatomy!.startRadius;
    const length = dimensions[1] - r0 * 0.6;
    const base = endOf(info.part, false, r0 * 0.6);
    const down = rotateVec(rotation, [0, -1, 0]);
    const stemDown = rotateVec(stem.part.rotation, [0, -1, 0]);
    const inward = unit(subVec3(stemDown, scale(down, dot(stemDown, down))));
    const side = cross(down, inward);
    sheet.grid(around, rows, true, (c, r) => {
      const v = r / (rows - 1);
      const a = (2 * Math.PI * c) / around;
      const radius = r === rows - 1 ? 0.0005 : r0 * 1.02 * (1 - v) ** 0.75;
      // Bows out, then hooks back in
      const bow = length * (0.55 * v * v - 0.3 * v);
      const centre = addVec3(addVec3(base, scale(down, v * length)), scale(inward, bow));
      const offset = addVec3(scale(inward, -radius * Math.cos(a)), scale(side, -radius * Math.sin(a)));
      return { position: addVec3(centre, offset), uv: [Math.cos(a), v], bones: [[i, 1]] };
    });
  });
  return sheet.build();
}

/** Put eyes on the head, and give each a socket or stalk of flesh. */
function placeEyes(infos: PartInfo[], look: LookGenes): Eye[] {
  if (look.eyePairs <= 0) return [];
  const trunk = lyingTrunk(infos);
  const root = infos.findIndex((p) => p.parent < 0);
  const anatomical = infos[root]!.part.anatomy !== undefined;
  const standing = anatomical && trunk.length === 0;
  const head = trunk[0] ?? infos[root]!;
  const bone = infos.indexOf(head);
  const field = new Field(infos, 0.001);

  let centre = head.part.position;
  let r = head.radius;
  let ahead: Vec3 = [1, 0, 0];
  if (trunk.length > 0) {
    const ends = trunkEnds(head);
    centre = ends.fore;
    r = ends.rFore;
    ahead = unit(subVec3(ends.fore, ends.aft));
  } else if (standing) {
    ahead = [0, 1, 0];
    centre = endOf(head.part, rotateVec(head.part.rotation, [0, 1, 0])[1] < 0, head.radius);
  }
  const radius = clamp(r * lerp(0.2, 0.46, look.eyeSize), 0.014, 0.09);
  /** Each group is kept or left out as one; the later choices are for when a limb is in the way. */
  const groups: Vec3[][][] = [];
  if (standing) {
    const arms = Math.max(3, new Set(infos.filter((p) => !p.trunk).map((p) => p.part.anatomy?.copy)).size);
    const count = Math.min(8, arms);
    const ring = (tilt: number) =>
      Array.from({ length: count }, (_, k): Vec3 => {
        const a = Math.PI / 2 + (2 * Math.PI * (k + 0.5)) / count;
        return [Math.sin(tilt) * Math.cos(a), Math.cos(tilt), Math.sin(tilt) * Math.sin(a)];
      });
    const tilt = lerp(0.5, 1.15, look.eyeSide);
    groups.push([ring(tilt), ring(tilt * 0.75), ring(tilt * 0.5)]);
  } else {
    const side: Vec3 = [0, 0, 1];
    const up = unit(cross(side, ahead));
    const pair = (turnOut: number, lift: number) =>
      [1, -1].map((s) =>
        unit(
          addVec3(
            scale(ahead, Math.cos(turnOut)),
            scale(addVec3(scale(up, Math.sin(lift)), scale(side, s * Math.cos(lift))), Math.sin(turnOut)),
          ),
        ),
      );
    for (let k = 0; k < look.eyePairs; k++) {
      const turnOut = lerp(0.65, 1.25, look.eyeSide) + k * 0.5;
      const lift = clamp(lerp(0.15, 1.05, look.eyeUp) + k * 0.2, 0, 1.25);
      groups.push([pair(turnOut, lift), pair(turnOut, 1.1), pair(turnOut + 0.4, 1.15), pair(0.6, 0.5), pair(0.6, 1.2)]);
    }
  }

  const eyes: Eye[] = [];
  const sockets: Shape[] = [];
  const stalk = look.eyeStalk > 0.4 ? radius * lerp(1.5, 5, look.eyeStalk) : 0;
  const inverse = quatInverse(head.part.rotation);
  /** Where the skin is in one direction, or nothing if a limb or another eye is there. */
  const surfaceAt = (direction: Vec3, size: number): Vec3 | undefined => {
    let t = r * 4;
    for (let i = 0; i < 60; i++) {
      const f = field.at(...addVec3(centre, scale(direction, t)));
      if (f < 0.001 || t <= 0) break;
      t -= Math.max(0.001, f * 0.7);
    }
    const at = addVec3(centre, scale(direction, Math.max(0, t)));
    const limb = infos.some((info, i) => !info.trunk && info.shapes.length > 0 && field.distances[i]! < size * 0.7);
    const taken = sockets.some((s) => Math.hypot(...subVec3(at, s.a)) < (size + s.ra) * 1.05);
    return limb || taken ? undefined : at;
  };
  groups.forEach((choices, g) => {
    const size = g > 0 ? radius * 0.72 : radius;
    for (const directions of choices) {
      const surfaces = directions.map((d) => surfaceAt(d, size));
      if (surfaces.some((at) => at === undefined)) continue;
      directions.forEach((direction, i) => {
        const surface = surfaces[i]!;
        const position = addVec3(surface, scale(direction, stalk + size * (stalk > 0 ? 0.3 : 0.05)));
        eyes.push({
          bone,
          position: rotateVec(inverse, subVec3(position, head.part.position)),
          direction: rotateVec(inverse, direction),
          radius: size,
        });
        const inner = addVec3(surface, scale(direction, -size * 0.6));
        const outer = addVec3(position, scale(direction, -size * 0.35));
        sockets.push(
          stalk > 0 ? cone(bone, inner, outer, size * 0.75, size * 0.95) : cone(bone, inner, outer, size * 1.12, size * 1.12),
        );
      });
      break;
    }
  });
  head.shapes.push(...sockets);
  return eyes;
}

/** Build the skin of a resting body. The same body and look always give the same skin. */
export function buildSkin(body: Phenotype, look: LookGenes): Skin {
  const { parts } = body.bodyPlan;
  const infos = describeParts(parts);
  const eyes = placeEyes(infos, look);

  let area = 0;
  let thinnest = Infinity;
  for (const { shapes, part } of infos) {
    for (const s of shapes) {
      const box = 4 * (s.half[0] * s.half[1] + s.half[1] * s.half[2] + s.half[0] * s.half[2]) * 2;
      area += s.kind === 'box' ? box : Math.PI * (s.ra + s.rb) * (Math.sqrt(s.len2) + s.ra);
    }
    if (!isFin(part) && !isClaw(part)) thinnest = Math.min(thinnest, ...shapes.map((s) => Math.max(s.ra, s.rb)));
  }
  const cell = clamp(Math.sqrt(area / TARGET_VERTICES), 0.008, Math.max(0.01, Math.min(0.03, thinnest * 0.75)));

  const trunk = infos.filter((p) => p.trunk && !isFin(p.part));
  return {
    bones: parts.map((p) => p.id),
    restPositions: parts.map((p) => p.position),
    restRotations: parts.map((p) => p.rotation),
    flesh: buildFlesh(infos, cell),
    membranes: buildMembranes(infos),
    claws: buildClaws(infos),
    eyes,
    girth: trunk.reduce((n, p) => n + p.radius, 0) / trunk.length,
    cell,
  };
}
