import type { BodyNode } from '../types.js';

export type Quat = [number, number, number, number];
export type Vec3 = [number, number, number];

export interface LocalAnchor {
  x: number;
  y: number;
  z: number;
}

/** Quaternion multiply (xyzw). */
export function mulQuat(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Rotate vector by quaternion (xyzw). */
export function rotateVec(q: Quat, v: Vec3): Vec3 {
  const [x, y, z] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

export function quatInverse(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function localToWorld(rotation: Quat, local: Vec3): Vec3 {
  return rotateVec(rotation, local);
}

export function worldToLocal(rotation: Quat, world: Vec3): Vec3 {
  return rotateVec(quatInverse(rotation), world);
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-5) return [0, -1, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Push a parent-local attach offset onto (or outside) the parent AABB surface
 * so limbs don't spawn nested inside the torso mesh.
 */
export function attachOnParentSurface(
  local: Vec3,
  parentDims: Vec3,
): Vec3 {
  const half: Vec3 = [
    Math.max(0.04, parentDims[0] * 0.5),
    Math.max(0.04, parentDims[1] * 0.5),
    Math.max(0.04, parentDims[2] * 0.5),
  ];
  let [lx, ly, lz] = local;
  if (Math.hypot(lx, ly, lz) < 1e-4) {
    ly = -half[1];
  }
  const ax = Math.abs(lx) / half[0];
  const ay = Math.abs(ly) / half[1];
  const az = Math.abs(lz) / half[2];
  const t = Math.max(ax, ay, az, 1e-6);
  const s = (1 / t) * 1.06;
  return [lx * s, ly * s, lz * s];
}

/** Parent-local hinge point for an edge, after reflection (negates X) and surface snap. */
export function hingeOffsetInParent(
  localAttach: Vec3,
  reflection: boolean | undefined,
  parentDims: Vec3,
): Vec3 {
  const local: Vec3 = reflection
    ? [-localAttach[0], localAttach[1], localAttach[2]]
    : [...localAttach];
  return attachOnParentSurface(local, parentDims);
}

/** Parent-local offset for extending a segment from a distal tip. */
export function distalExtensionOffset(parentDims: Vec3): Vec3 {
  return [0, -parentDims[1] * 0.85, 0];
}

/** Parent-local offset for anterior/posterior body-axis chains. */
export function anteriorChainOffset(parentDims: Vec3): Vec3 {
  return [-parentDims[0] * 0.7 - parentDims[1] * 0.3, 0, 0];
}

/** Mirror an attach position across the sagittal (XY) plane. */
export function mirrorAttachPosition(position: Vec3): Vec3 {
  const mirrored: Vec3 = [position[0], position[1], -position[2]];
  if (Math.abs(mirrored[2]) < 0.04) {
    mirrored[2] = mirrored[2] <= 0 ? -0.18 : 0.18;
  }
  return mirrored;
}

/** Stochastic parent-local attach offset for mutation topology growth. */
export function suggestRandomAttachOffset(
  parent: Pick<BodyNode, 'dimensions'>,
  walkBias: boolean,
  rng: () => number,
  yaw = rng() * Math.PI * 2,
): Vec3 {
  const parentHalf =
    Math.max(parent.dimensions[0], parent.dimensions[1], parent.dimensions[2]) * 0.5;
  const radial = parentHalf * (0.85 + rng() * 0.35);
  if (walkBias) {
    if (rng() < 0.3) {
      const anterior = rng() < 0.5;
      return anterior
        ? [-(parentHalf * (0.7 + rng() * 0.4)), (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.1]
        : [Math.cos(yaw) * radial * 0.6, (rng() - 0.5) * 0.06, Math.sin(yaw) * radial];
    }
    return [
      Math.cos(yaw) * radial,
      -parent.dimensions[1] * (0.35 + rng() * 0.35),
      Math.sin(yaw) * radial * 0.85,
    ];
  }
  return [(rng() * 2 - 1) * 0.25, -0.2 - rng() * 0.2, (rng() * 2 - 1) * 0.1];
}

/** Default limb attachment when an editor adds topology without explicit transforms. */
export function defaultEdgeTransform(
  childIndex: number,
  taskId?: string,
): { position: Vec3; rotation: Quat } {
  if (taskId === 'swim') {
    // Lateral fins, posterior tail, dorsal/ventral paddles — cycle so stacked
    // LLM limbs without explicit positions do not all attach at one point.
    const swimSlots: Vec3[] = [
      [0.05, 0, 0.16],
      [0.05, 0, -0.16],
      [-0.38, 0, 0],
      [0.05, 0.12, 0],
      [0.05, -0.1, 0],
      [-0.2, 0, 0.12],
      [-0.2, 0, -0.12],
      [0.15, 0, 0.1],
    ];
    return { position: swimSlots[childIndex % swimSlots.length]!, rotation: [0, 0, 0, 1] };
  }
  const slots: Vec3[] = [
    [-0.18, -0.35, 0.12],
    [0.18, -0.35, 0.12],
    [-0.18, -0.35, -0.12],
    [0.18, -0.35, -0.12],
    [0, -0.35, 0.18],
    [-0.18, -0.35, 0],
    [-0.28, 0, 0],
    [0.12, -0.02, 0.22],
    [0.12, -0.02, -0.22],
    [-0.12, 0, 0.2],
  ];
  return { position: slots[childIndex % slots.length]!, rotation: [0, 0, 0, 1] };
}

/** Fallback graft attach when the replaced edge is missing. */
export const GRAFT_ATTACH_OFFSET: Vec3 = [0, -0.25, 0];
export const GRAFT_ROOT_ATTACH_OFFSET: Vec3 = [0, -0.3, 0];

/** Cylinder half-height of a capsule part, excluding its rounded caps. */
export function capsuleHalfHeight(dims: Vec3): number {
  return Math.max(0.05, dims[1] * 0.5 - capsuleRadius(dims));
}

export function capsuleRadius(dims: Vec3): number {
  return Math.max(dims[0], dims[2]) * 0.5;
}

/** Distance from a part's centre to either end of its long axis (local Y). */
export function longAxisHalfExtent(shape: BodyNode['shape'], dims: Vec3): number {
  return shape === 'capsule' ? capsuleHalfHeight(dims) + capsuleRadius(dims) : dims[1] * 0.5;
}

/** Shortest rotation taking a limb's distal direction (local -Y) onto a unit direction. */
export function rotationFromDistalAxis(dir: Vec3): Quat {
  const w = 1 - dir[1];
  if (w < 1e-6) return [1, 0, 0, 0]; // straight up: half turn about X
  const len = Math.hypot(dir[2], dir[0], w);
  return [-dir[2] / len, 0, dir[0] / len, w / len];
}

export interface ChildAttachFrame {
  hingeWorld: Vec3;
  childComWorld: Vec3;
  childRotation: Quat;
}

/**
 * Genotype edge → phenotype world frame.
 * The limb's long axis (local Y, -Y distal) points along the attach direction, further
 * turned by the edge rotation, and its near end sits exactly on the hinge.
 */
export function computeChildAttachFrame(opts: {
  parentPosition: Vec3;
  parentRotation: Quat;
  parentDimensions: Vec3;
  localAttach: Vec3;
  edgeRotation: Quat;
  reflection?: boolean;
  childShape: BodyNode['shape'];
  childDimensions: Vec3;
}): ChildAttachFrame {
  const hingeLocal = hingeOffsetInParent(
    opts.localAttach,
    opts.reflection,
    opts.parentDimensions,
  );
  const hingeWorld = addVec3(opts.parentPosition, localToWorld(opts.parentRotation, hingeLocal));
  const childRotation = mulQuat(
    mulQuat(opts.parentRotation, rotationFromDistalAxis(normalizeVec3(hingeLocal))),
    opts.edgeRotation,
  );
  const reach = longAxisHalfExtent(opts.childShape, opts.childDimensions);
  const childComWorld = addVec3(hingeWorld, localToWorld(childRotation, [0, -reach, 0]));

  return { hingeWorld, childComWorld, childRotation };
}

/** World hinge → Rapier body-local anchor points for parent and child. */
export function hingeToLocalAnchors(opts: {
  parentCom: Vec3;
  parentRotation: Quat;
  childCom: Vec3;
  childRotation: Quat;
  hingeWorld: Vec3;
}): { parent: LocalAnchor; child: LocalAnchor } {
  const parentOff = subVec3(opts.hingeWorld, opts.parentCom);
  const childOff = subVec3(opts.hingeWorld, opts.childCom);
  const parentLocal = worldToLocal(opts.parentRotation, parentOff);
  const childLocal = worldToLocal(opts.childRotation, childOff);
  return {
    parent: { x: parentLocal[0], y: parentLocal[1], z: parentLocal[2] },
    child: { x: childLocal[0], y: childLocal[1], z: childLocal[2] },
  };
}

/** Body-local point → world position given COM translation and orientation. */
export function localPointToWorld(
  translation: { x: number; y: number; z: number },
  rotation: Quat,
  local: LocalAnchor,
): Vec3 {
  const rotated = localToWorld(rotation, [local.x, local.y, local.z]);
  return [translation.x + rotated[0], translation.y + rotated[1], translation.z + rotated[2]];
}
