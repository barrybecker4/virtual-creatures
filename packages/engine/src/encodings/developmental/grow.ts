import {
  addVec3,
  capsuleHalfHeight,
  capsuleRadius,
  longAxisHalfExtent,
  mulQuat,
  rotateVec,
  subVec3,
  type Quat,
  type Vec3,
} from '../../kinematics/bodyKinematics.js';
import type { Genotype, NeuronSpec, PartAnatomy, PartRole, Phenotype, RigidPart } from '../../types.js';
import { clamp, lerp } from '../../util/rng.js';
import { wrapPhase } from '../rhythmGenes.js';
import {
  asDevelopmental,
  MAX_RADIAL_SPINE,
  type DevelopmentalData,
  type LimbGenes,
  type SpineGenes,
} from './genome.js';

/** Most parts a body may grow. Each one costs simulation time. */
export const MAX_PARTS = 24;

const QUARTER = Math.PI / 2;
const ROOT_POSITION: Vec3 = [0, 1.15, 0];
const IDENTITY: Quat = [0, 0, 0, 1];
const MIN_RADIUS = 0.02;
/** Shortest straight stretch of a capsule (the simulator allows no less). */
const MIN_STRAIGHT = 0.1;
const BLADE_THICKNESS = 0.04;
/** Length of each section of a fin relative to the one before. */
const SECTION_SHRINK = 0.85;
/** How deep a limb is rooted in the body, as a share of the body's radius. */
const ROOTED = 0.8;
/** Overlap (m) between parts not joined to one another that is still harmless. */
const TOUCH_TOLERANCE = 0.005;

function turn(axis: 0 | 1 | 2, angle: number): Quat {
  const q: Quat = [0, 0, 0, Math.cos(angle / 2)];
  q[axis] = Math.sin(angle / 2);
  return q;
}

/**
 * Parts grow along their local -Y. Limbs are first grown in one standard pose: outward is +Z,
 * down is -Y and forward is +X, with local X level and local Z up. They are then copied around
 * the body, which is what makes every copy identical.
 */
function limbFrame(droop: number, sweep: number): Quat {
  const level = mulQuat(turn(1, sweep), turn(0, -QUARTER));
  return mulQuat(level, turn(0, droop));
}

/** Thickness along the spine, from head (0) to tail (1). */
function spineRadius(s: SpineGenes, at: number): number {
  const swell = 1 + s.bulge * Math.exp(-(((at - s.bulgeAt) / 0.3) ** 2));
  const head = lerp(s.head, 1, Math.min(1, at / 0.25));
  return Math.max(0.035, s.radius * swell * head * (1 - s.taper * at ** 1.5));
}

interface SpineSegment {
  part: RigidPart;
  radius: number;
  /** Delay of this segment's joint behind the body's beat. */
  delay: number;
  tilt: Quat;
}

function linked(genes: Omit<NeuronSpec, 'kind' | 'delay'> & { delay: number }): NeuronSpec {
  return { kind: 'linked', ratio: 1, dutyCycle: 1, ...genes, delay: wrapPhase(genes.delay) };
}

/** Place a part so it starts at a hinge and runs along its own -Y, rooted `sunk` deep. */
function placed(
  hinge: Vec3,
  rotation: Quat,
  shape: RigidPart['shape'],
  dimensions: Vec3,
  sunk: number,
): Pick<RigidPart, 'shape' | 'dimensions' | 'position' | 'rotation'> {
  const reach = longAxisHalfExtent(shape, dimensions) - sunk;
  return {
    shape,
    dimensions,
    rotation,
    position: addVec3(hinge, rotateVec(rotation, [0, -reach, 0])),
  };
}

/** Where the next part of a chain hinges: a little inside the far end of this one. */
function farHinge(part: RigidPart, sunk: number): Vec3 {
  const reach = longAxisHalfExtent(part.shape, part.dimensions) - sunk;
  return addVec3(part.position, rotateVec(part.rotation, [0, -reach, 0]));
}

function capsule(straight: number, radius: number): Vec3 {
  return [2 * radius, Math.max(MIN_STRAIGHT, straight) + 2 * radius, 2 * radius];
}

function growSpine(data: DevelopmentalData): { segments: SpineSegment[]; tail: RigidPart[] } {
  const s = data.spine;
  const radial = data.plan.symmetry === 'radial';
  const count = radial ? Math.min(MAX_RADIAL_SPINE, s.segments) : s.segments;
  const middle = Math.floor((count - 1) / 2);
  // A radial body stands its spine on end, tail down
  const posture = radial ? turn(2, QUARTER) : IDENTITY;
  const tailward: Quat = [-0.5, -0.5, -0.5, 0.5]; // local -Y = -X, local Z = up
  const towardTail = mulQuat(posture, tailward);
  const towardHead = mulQuat(posture, mulQuat(turn(1, Math.PI), tailward)); // local -Y = +X, Z = up
  const bend = (toTail: boolean): Vec3 => {
    const c = Math.cos(s.bend);
    return [Math.sin(s.bend), 0, toTail ? -c : c];
  };

  const segments: SpineSegment[] = new Array(count);
  const anatomy = (i: number, toTail: boolean): PartAnatomy => {
    const ends: [number, number] = [spineRadius(s, i / count), spineRadius(s, (i + 1) / count)];
    const [startRadius, endRadius] = toTail ? ends : [ends[1], ends[0]];
    const role = i === 0 && count > 1 ? 'head' : 'spine';
    return { role, segment: i, side: 0, startRadius, endRadius };
  };
  const joint = (toTail: boolean, anchor: Vec3): RigidPart['joint'] => ({
    type: 'hinge',
    limits: [-s.range, s.range],
    axis: bend(toTail),
    anchor,
  });

  const grow = (i: number, from: SpineSegment | undefined, toTail: boolean): SpineSegment => {
    const shape = anatomy(i, toTail);
    const radius = (shape.startRadius + shape.endRadius) / 2;
    const dims = capsule(s.length, radius);
    const rest = toTail ? towardTail : towardHead;
    const tilt = from ? mulQuat(from.tilt, turn(2, toTail ? s.arch : -s.arch)) : IDENTITY;
    const rotation = mulQuat(tilt, rest);
    if (!from) {
      return {
        radius,
        tilt,
        delay: 0,
        part: {
          id: `s${i}`,
          shape: 'capsule',
          dimensions: dims,
          position: ROOT_POSITION,
          rotation,
          neurons: [],
          anatomy: shape,
        },
      };
    }
    const outward = from.part.id === `s${middle}` && !toTail ? turnedAround(from.part) : from.part;
    const hinge = farHinge(outward, from.radius / 2);
    // Delays follow the spine from head to tail, whichever way this part hangs from the root
    const step = (from.part.id === `s${middle}` ? 0.5 : 1) * s.drive.wave * (toTail ? 1 : -1);
    return {
      radius,
      tilt,
      delay: from.delay + step,
      part: {
        id: `s${i}`,
        ...placed(hinge, rotation, 'capsule', dims, radius / 2),
        parentId: from.part.id,
        joint: joint(toTail, hinge),
        neurons: [linked({ delay: step, amplitude: s.drive.amplitude, offset: s.drive.offset, snap: s.drive.snap })],
        anatomy: shape,
      },
    };
  };

  segments[middle] = grow(middle, undefined, true);
  for (let i = middle + 1; i < count; i++) segments[i] = grow(i, segments[i - 1], true);
  for (let i = middle - 1; i >= 0; i--) segments[i] = grow(i, segments[i + 1], false);

  if (s.tail === 'none') return { segments, tail: [] };
  const last = segments[count - 1]!;
  const size = s.tailSize;
  const rotation = mulQuat(mulQuat(last.tilt, towardTail), turn(1, s.tailTwist));
  const tail: RigidPart[] = [];
  for (let i = 0; i < s.tailSections; i++) {
    const before = tail[i - 1] ?? last.part;
    const hinge = farHinge(before, i === 0 ? last.radius / 2 : 0);
    const delay = (i === 0 && count - 1 === middle ? 0.5 : 1) * s.drive.wave;
    const scale = size * SECTION_SHRINK ** i;
    tail.push({
      id: `tail${i}`,
      ...placed(hinge, rotation, 'box', [0.2 * scale, 0.22 * scale, BLADE_THICKNESS], 0),
      parentId: before.id,
      joint: { ...joint(true, hinge)!, axis: rotateVec(turn(1, -s.tailTwist), bend(true)) },
      neurons: [linked({ delay, amplitude: s.drive.amplitude, offset: s.drive.offset, snap: s.drive.snap })],
      anatomy: {
        role: 'fin',
        segment: count + i,
        side: 0,
        startRadius: before.anatomy!.endRadius,
        endRadius: 0.1 * scale,
      },
    });
  }
  return { segments, tail };
}

/** The same part described from its other end, so a chain can leave the root both ways. */
function turnedAround(part: RigidPart): RigidPart {
  return { ...part, rotation: mulQuat(part.rotation, turn(0, Math.PI)) };
}

/** Joints along one limb, with the finer details left off when there is no room for them. */
interface LimbDetail {
  segments: number;
  branches: number;
  /** Sections of the tip, or 0 to leave it off. */
  tip: number;
}

/** From full detail to a bare stump, in the order details are given up. */
function limbDetails(limb: LimbGenes): LimbDetail[] {
  const out: LimbDetail[] = [];
  const full = limb.tip === 'none' ? 0 : limb.tip === 'claw' ? 1 : limb.tipSections;
  for (let n = limb.segments; n >= 1; n--) out.push({ segments: n, branches: branchesAt(limb, n), tip: full });
  for (let tip = full - 1; tip >= 0; tip--) out.push({ segments: 1, branches: 1, tip });
  return out;
}

/** A limb splits before its last segment, so it needs at least two. */
function branchesAt(limb: LimbGenes, segments: number): number {
  return segments > 1 ? limb.branches : 1;
}

function partsPerLimb(limb: LimbGenes, d: LimbDetail): number {
  const tip = limb.tip === 'claw' ? 2 * d.tip : d.tip;
  return d.segments - 1 + d.branches * (1 + tip);
}

/** Grow one limb in the standard pose, hinged at the origin. Parents come before children. */
function growLimb(limb: LimbGenes, index: number, detail: LimbDetail, scale: number, radius0: number): RigidPart[] {
  const parts: RigidPart[] = [];
  const { drive } = limb;
  const senses = {
    touchPhase: drive.touchPhase,
    touchOffset: drive.touchOffset,
    pitchOffset: drive.pitchOffset,
    rollOffset: drive.rollOffset,
  };

  const add = (
    parent: RigidPart | undefined,
    role: PartRole,
    rotation: Quat,
    shape: RigidPart['shape'],
    dims: Vec3,
    sunk: number,
    radii: [number, number],
    /** `turned`: how far the part is already turned about its length, which its hinge is not. */
    opts: { turned?: number; flip?: boolean; hinge?: number; aside?: number } = {},
  ): RigidPart => {
    const anchor: Vec3 = parent
      ? addVec3(
          farHinge(parent, parent.shape === 'capsule' ? capsuleRadius(parent.dimensions) / 2 : 0),
          rotateVec(parent.rotation, [opts.aside ?? 0, 0, 0]),
        )
      : [0, 0, 0];
    const swing = opts.hinge ?? (parent ? limb.flex : limb.swing);
    const sign = opts.flip ? -1 : 1;
    const axis: Vec3 = [sign * Math.cos(swing), 0, sign * Math.sin(swing)];
    const part: RigidPart = {
      id: `${parts.length}`,
      ...placed(anchor, rotation, shape, dims, sunk),
      parentId: parent?.id,
      joint: {
        type: 'hinge',
        limits: [-limb.range, limb.range],
        axis: rotateVec(turn(1, -(opts.turned ?? 0)), axis),
        anchor,
      },
      neurons: [
        linked({
          delay: parent ? drive.wave : drive.phase,
          ratio: drive.ratio,
          amplitude: parent ? drive.flexAmplitude : drive.amplitude,
          dutyCycle: drive.dutyCycle,
          snap: drive.snap,
          offset: parent ? 0 : drive.offset,
          ...(parent ? {} : senses),
        }),
      ],
      anatomy: {
        role,
        segment: parent ? parent.anatomy!.segment + 1 : 0,
        limb: index,
        copy: 0,
        side: 0,
        startRadius: radii[0],
        endRadius: radii[1],
      },
    };
    parts.push(part);
    return part;
  };

  const radiusAt = (k: number) => Math.max(MIN_RADIUS, radius0 * limb.taper ** k);
  const segment = (parent: RigidPart | undefined, k: number, rotation: Quat, aside = 0) => {
    // Branches are thinner than an unbranched limb, like twigs, so they fit side by side
    const share = k > 0 && k === detail.segments - 1 ? Math.sqrt(detail.branches) : 1;
    const radii = [k, k + 1].map((i) => Math.max(MIN_RADIUS, radiusAt(i) / share)) as [number, number];
    const r = (radii[0] + radii[1]) / 2;
    const dims = capsule(limb.length * scale * limb.shrink ** k - 2 * r, r);
    const role = limb.tip === 'tentacle' ? 'tentacle' : 'limb';
    return add(parent, role, rotation, 'capsule', dims, r / 2, radii, { aside: aside * r });
  };

  let droop = limb.droop;
  /** The next joint's rest angle, stopping short of curling under the body or over its back. */
  const curl = (): Quat => {
    const next = clamp(droop + limb.knee, -1.3, QUARTER);
    const bend = turn(0, next - droop);
    droop = next;
    return bend;
  };
  /** Branches sit side by side and fan out fore and aft. */
  const middleBranch = (detail.branches - 1) / 2;
  const fan = (b: number) => turn(2, middleBranch > 0 ? (limb.spread * (b - middleBranch)) / middleBranch : 0);

  const growTip = (stem: RigidPart, rotation: Quat, k: number) => {
    const r = radiusAt(k);
    const size = limb.tipSize * Math.sqrt(scale);
    if (limb.tip === 'fin' || limb.tip === 'paddle') {
      const [wide, long] = limb.tip === 'fin' ? [0.11, 0.26] : [0.2, 0.18];
      let from = stem;
      const q = mulQuat(rotation, turn(1, limb.tipTwist));
      for (let i = 0; i < detail.tip; i++) {
        const scale = size * SECTION_SHRINK ** i;
        const dims: Vec3 = [wide * scale, long * scale, BLADE_THICKNESS];
        from = add(from, 'fin', q, 'box', dims, 0, [i === 0 ? r : from.anatomy!.endRadius, dims[0] / 2], {
          turned: limb.tipTwist,
        });
      }
    } else if (limb.tip === 'claw') {
      const thick = Math.max(MIN_RADIUS, r * 0.8);
      for (const way of [-1, 1]) {
        const dims = capsule(0.1 * size, thick);
        // Pincers hinge against one another, so the same beat opens and shuts them
        add(stem, 'claw', mulQuat(rotation, turn(2, way * 0.55)), 'capsule', dims, thick / 2, [thick, thick / 3], {
          hinge: QUARTER,
          flip: way < 0,
          aside: way * thick * 1.05,
        });
      }
    } else if (limb.tip === 'tentacle') {
      let from = stem;
      let q = rotation;
      for (let i = 0; i < detail.tip; i++) {
        if (i > 0) q = mulQuat(q, curl());
        const radii: [number, number] = [radiusAt(k + i), radiusAt(k + i + 1)];
        const thin = (radii[0] + radii[1]) / 2;
        from = add(from, 'tentacle', q, 'capsule', capsule(0.13 * size, thin), thin / 2, radii);
      }
    }
  };

  let stem: RigidPart | undefined;
  let rotation = limbFrame(limb.droop, limb.sweep);
  const stemLength = Math.max(1, detail.segments - 1);
  for (let k = 0; k < stemLength; k++) {
    if (k > 0) rotation = mulQuat(rotation, curl());
    stem = segment(stem, k, rotation);
  }
  const bend = curl();
  const split = droop;
  for (let b = 0; b < detail.branches; b++) {
    droop = split;
    let end = stem!;
    let q = mulQuat(mulQuat(rotation, fan(b)), bend);
    if (detail.segments > 1) {
      end = segment(end, detail.segments - 1, q, (b - middleBranch) * 2.1);
      if (detail.tip > 0) q = mulQuat(q, curl());
    }
    if (detail.tip > 0) growTip(end, q, detail.segments);
  }
  return parts;
}

/** Reflect a part left to right. Hinge axes are rotations, so they reflect the opposite way. */
function mirrored(part: RigidPart): RigidPart {
  const flip = ([x, y, z]: Vec3): Vec3 => [x, y, -z];
  const [x, y, z, w] = part.rotation;
  const axis = part.joint!.axis;
  return {
    ...part,
    position: flip(part.position),
    rotation: [-x, -y, z, w],
    joint: { ...part.joint!, axis: [-axis[0], -axis[1], axis[2]], anchor: flip(part.joint!.anchor) },
  };
}

function turned(part: RigidPart, q: Quat): RigidPart {
  return {
    ...part,
    position: rotateVec(q, part.position),
    rotation: mulQuat(q, part.rotation),
    joint: { ...part.joint!, anchor: rotateVec(q, part.joint!.anchor) },
  };
}

/** One place a limb type grows: a mirrored pair or a whole ring, never part of one. */
interface LimbSite {
  limb: number;
  spine: SpineSegment;
  /** 0 to 1 along the spine, for gradients. */
  at: number;
  /** Counted from the head, for delays along the body. */
  order: number;
  copies: number;
}

function limbSites(data: DevelopmentalData, spine: SpineSegment[]): LimbSite[] {
  const sites: LimbSite[] = [];
  const last = spine.length - 1;
  const along = (i: number) => (last === 0 ? 0.5 : i / last);
  data.limbs.forEach((limb, index) => {
    const site = (i: number, order: number, copies: number) =>
      sites.push({ limb: index, spine: spine[i]!, at: along(i), order, copies });
    if (data.plan.symmetry === 'radial') {
      site(Math.round(limb.from * last), 0, data.plan.arms);
    } else if (limb.place !== 'sides') {
      site(limb.place === 'front' ? 0 : last, 0, data.plan.arms);
    } else {
      const lo = Math.round(Math.min(limb.from, limb.to) * last);
      const hi = Math.round(Math.max(limb.from, limb.to) * last);
      let order = 0;
      for (let i = lo; i <= hi; i += limb.every) site(i, order++, 2);
    }
  });
  return sites;
}

/** Trim detail, and only then whole pairs or rings, until the body fits its budget of parts. */
function fitToBudget(
  data: DevelopmentalData,
  sites: LimbSite[],
  budget: number,
): { sites: LimbSite[]; details: LimbDetail[][] } {
  const details = data.limbs.map(limbDetails);
  let kept = sites;
  const cost = (limb: number) =>
    kept.filter((s) => s.limb === limb).reduce((n, s) => n + s.copies, 0) *
    partsPerLimb(data.limbs[limb]!, details[limb]![0]!);
  const total = () => data.limbs.reduce((n, _, i) => n + cost(i), 0);
  while (total() > budget && kept.length > 0) {
    const bySize = data.limbs.map((_, i) => i).sort((a, b) => cost(b) - cost(a) || a - b);
    const trimmable = bySize.find((i) => cost(i) > 0 && details[i]!.length > 1);
    if (trimmable !== undefined) {
      details[trimmable]!.shift();
    } else {
      const victim = kept.map((s) => s.limb).lastIndexOf(bySize[0]!);
      kept = kept.filter((_, i) => i !== victim);
    }
  }
  return { sites: kept, details };
}

/** Attach every copy of a limb for one site. */
function copiesOf(
  data: DevelopmentalData,
  site: LimbSite,
  siteIndex: number,
  detail: LimbDetail,
  /** Turn of a second ring so its arms grow between those of the first. */
  ringTurn: number,
): RigidPart[] {
  const limb = data.limbs[site.limb]!;
  const { drive } = limb;
  const { spine } = site;
  const ring = data.plan.symmetry === 'radial' || limb.place !== 'sides';
  const body = spine.part;
  const straight = capsuleHalfHeight(body.dimensions);
  const R = spine.radius;

  // Neighbouring limbs must fit side by side on the body
  const room = ring ? (Math.PI * ROOTED * R) / site.copies : R * 0.5;
  const radius = Math.max(MIN_RADIUS, Math.min(limb.radius, ringTurn > 0 ? room * 0.6 : room));
  const scale = 1 + limb.gradient * (site.at - 0.5);
  const standard = growLimb(limb, site.limb, detail, scale, radius);

  const finish = (parts: RigidPart[], copy: number, side: -1 | 0 | 1, delay: number, anchor: Vec3) =>
    parts.map((p, i): RigidPart => {
      const neurons = structuredClone(p.neurons);
      if (i === 0) {
        const n = neurons[0]!;
        // Timed from the body's beat, so retiming the spine leaves the legs in step
        n.delay = wrapPhase(n.delay! + drive.along * site.order + delay - spine.delay);
        if (side === -1) n.rollOffset = -n.rollOffset!;
      }
      return {
        ...p,
        id: `l${siteIndex}.${copy}.${p.id}`,
        parentId: p.parentId === undefined ? body.id : `l${siteIndex}.${copy}.${p.parentId}`,
        position: addVec3(p.position, anchor),
        joint: { ...p.joint!, anchor: addVec3(p.joint!.anchor, anchor) },
        neurons,
        anatomy: { ...p.anatomy!, copy: siteIndex * 16 + copy, side },
      };
    });

  if (!ring) {
    const a = clamp(limb.droop, -0.85, 0.85);
    const offset = rotateVec(spine.tilt, [0, -Math.sin(a) * ROOTED * R, 0]);
    const left = addVec3(addVec3(body.position, offset), [0, 0, Math.cos(a) * ROOTED * R]);
    const right: Vec3 = [left[0], left[1], -left[2]];
    return [
      ...finish(standard, 0, 1, 0, left),
      ...finish(standard.map(mirrored), 1, -1, drive.sides, right),
    ];
  }

  const radial = data.plan.symmetry === 'radial';
  const front = limb.place === 'front';
  // Turn the standard pose so that "down" runs along the body: off the end of a lying spine
  const pose = radial ? IDENTITY : turn(2, front ? QUARTER : -QUARTER);
  const axis: 0 | 1 = radial ? 1 : 0;
  const a = radial ? clamp(limb.droop, -0.85, 0.85) : clamp(limb.droop, 0.1, 1.1);
  const end = radial ? straight * Math.sin(a) : straight;
  const attach = rotateVec(pose, [0, -end - Math.sin(a) * ROOTED * R, Math.cos(a) * ROOTED * R]);
  const out: RigidPart[] = [];
  for (let k = 0; k < site.copies; k++) {
    const angle = (radial ? QUARTER : 0) + ringTurn + (2 * Math.PI * (k + (radial ? 0 : 0.5))) / site.copies;
    const around = mulQuat(spine.tilt, turn(axis, angle));
    const q = mulQuat(around, pose);
    const fore = radial ? Math.sin(angle) : 0;
    const copy = standard.map((p) => turned(p, q));
    if (radial) {
      // Tilt is felt along the body's own axes, so turn each arm's response with it
      const n = copy[0]!.neurons[0]!;
      const [pitchOffset, , rollOffset] = rotateVec(around, [n.pitchOffset!, 0, n.rollOffset!]);
      copy[0] = { ...copy[0]!, neurons: [{ ...n, pitchOffset, rollOffset }] };
    }
    const delay = drive.sides * k - drive.along * fore;
    out.push(...finish(copy, k, 0, delay, addVec3(body.position, rotateVec(around, attach))));
  }
  return out;
}

/** Line segments with a thickness that fill a part, for finding overlaps. */
function skeleton(part: RigidPart): Array<{ a: Vec3; b: Vec3; r: number }> {
  const end = (x: number, y: number): Vec3 => addVec3(part.position, rotateVec(part.rotation, [x, y, 0]));
  if (part.shape === 'capsule') {
    const h = capsuleHalfHeight(part.dimensions);
    return [{ a: end(0, -h), b: end(0, h), r: capsuleRadius(part.dimensions) }];
  }
  const [w, h, d] = part.dimensions;
  const r = d / 2;
  return [-1, 0, 1].map((x) => ({ a: end(x * (w / 2 - r), -h / 2 + r), b: end(x * (w / 2 - r), h / 2 - r), r }));
}

/** Shortest distance between two line segments. */
function segmentDistance(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3): number {
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const d1 = subVec3(q1, p1);
  const d2 = subVec3(q2, p2);
  const r = subVec3(p1, p2);
  const a = Math.max(1e-9, dot(d1, d1));
  const e = Math.max(1e-9, dot(d2, d2));
  const f = dot(d2, r);
  const c = dot(d1, r);
  const b = dot(d1, d2);
  const denom = a * e - b * b;
  let s = denom > 1e-9 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
  let t = (b * s + f) / e;
  if (t < 0 || t > 1) {
    t = clamp(t, 0, 1);
    s = clamp((b * t - c) / a, 0, 1);
  }
  return Math.hypot(...r.map((x, i) => x + d1[i]! * s - d2[i]! * t));
}

/** How deep two parts sink into one another (negative = clear of each other). */
export function partOverlap(a: RigidPart, b: RigidPart): number {
  let deepest = -Infinity;
  for (const s of skeleton(a)) {
    for (const t of skeleton(b)) {
      deepest = Math.max(deepest, s.r + t.r - segmentDistance(s.a, s.b, t.a, t.b));
    }
  }
  return deepest;
}

/** Parts joined by a hinge overlap there on purpose, and do not push one another. */
function joined(a: RigidPart, b: RigidPart): boolean {
  return a.parentId === b.id || b.parentId === a.id;
}

function collides(group: RigidPart[], body: RigidPart[]): boolean {
  return group.some((p, i) =>
    [...body, ...group.slice(0, i)].some((q) => !joined(p, q) && partOverlap(p, q) > TOUCH_TOLERANCE),
  );
}

/** The genome with its size gene worked into the lengths it scales. */
function scaled(data: DevelopmentalData): DevelopmentalData {
  const { size } = data.plan;
  const { spine } = data;
  return {
    ...data,
    spine: { ...spine, length: spine.length * size, radius: spine.radius * size, tailSize: spine.tailSize * size },
    limbs: data.limbs.map((l) => ({
      ...l,
      length: l.length * size,
      radius: l.radius * size,
      tipSize: l.tipSize * size,
    })),
  };
}

/** Grow a genome into a body. The same genes always grow the same body. */
export function growBody(genotype: Genotype): Phenotype {
  const data = scaled(asDevelopmental(genotype));
  const { segments, tail } = growSpine(data);
  const middle = Math.floor((segments.length - 1) / 2);
  const parts: RigidPart[] = [];
  for (let i = middle; i < segments.length; i++) parts.push(segments[i]!.part);
  for (let i = middle - 1; i >= 0; i--) parts.push(segments[i]!.part);
  // A crown of limbs takes the place of a tail fin
  const crowned = data.plan.symmetry === 'bilateral' && data.limbs.some((l) => l.place === 'rear');
  if (!crowned) parts.push(...tail);

  const { sites, details } = fitToBudget(data, limbSites(data, segments), MAX_PARTS - parts.length);
  const rings = new Map<string, number>();
  sites.forEach((site, index) => {
    const ringKey = `${site.spine.part.id}:${data.limbs[site.limb]!.place}`;
    const before = rings.get(ringKey) ?? 0;
    const isRing = data.plan.symmetry === 'radial' || data.limbs[site.limb]!.place !== 'sides';
    if (isRing && before >= 2) return;
    // Give up detail before giving up the limbs; a pair or ring is kept or dropped as one
    for (const detail of details[site.limb]!) {
      const group = copiesOf(data, site, index, detail, isRing && before === 1 ? Math.PI / site.copies : 0);
      if (collides(group, parts)) continue;
      parts.push(...group);
      rings.set(ringKey, before + 1);
      break;
    }
  });

  if (!data.rhythm.sensing) {
    for (const p of parts) for (const n of p.neurons) clearSenses(n);
  }
  return {
    bodyPlan: { parts, rootId: parts[0]!.id },
    controller: {
      joints: parts.map((p) => ({ partId: p.id, neurons: p.neurons })),
      rhythm: { ...data.rhythm },
    },
  };
}

function clearSenses(n: NeuronSpec): void {
  delete n.touchPhase;
  delete n.touchOffset;
  delete n.pitchOffset;
  delete n.rollOffset;
}
