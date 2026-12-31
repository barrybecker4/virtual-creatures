import { rotateVec, subVec3, type Vec3 } from '../kinematics/bodyKinematics.js';
import type { RigidPart } from '../types.js';

export interface MotorGains {
  /** Torque per radian of angle error (N·m/rad). */
  stiffness: number;
  /** Torque per rad/s of speed error (N·m·s/rad). */
  damping: number;
}

/** Mass and mean moment of inertia about its own centre, as Rapier computed them. */
export interface PartMass {
  mass: number;
  inertia: number;
}

/**
 * How fast a limb answers its motor (rad/s of the spring's natural frequency).
 * Water needs a quicker response to push against drag.
 */
const RESPONSE_LAND = 30;
const RESPONSE_WATER = 60;

/** Ceiling so very large limbs do not get unlimited torque (these were the old fixed gains). */
const MAX_STIFFNESS_LAND = 20;
const MAX_STIFFNESS_WATER = 16;

/**
 * Critically damped hinge gains scaled to the inertia the joint actually moves.
 *
 * One fixed strength for every joint threw small limbs around hard enough to break the
 * simulation. The inertia is that of the limb and everything beyond it against the rest of
 * the body, both about the hinge axis, combined like a reduced mass: whichever side is
 * lighter is the one that swings.
 */
export function motorGainsByPart(
  parts: RigidPart[],
  massOf: (partId: string) => PartMass,
  water: boolean,
): Map<string, MotorGains> {
  const parentOf = new Map(parts.map((p) => [p.id, p.parentId]));
  const isBeyond = (partId: string, jointPartId: string): boolean => {
    let id: string | undefined = partId;
    while (id !== undefined && id !== jointPartId) id = parentOf.get(id);
    return id === jointPartId;
  };

  const response = water ? RESPONSE_WATER : RESPONSE_LAND;
  const maxStiffness = water ? MAX_STIFFNESS_WATER : MAX_STIFFNESS_LAND;
  const gains = new Map<string, MotorGains>();
  for (const part of parts) {
    if (!part.joint) continue;
    const axis = unit(rotateVec(part.rotation, part.joint.axis));
    let limb = 0;
    let rest = 0;
    for (const other of parts) {
      const { mass, inertia } = massOf(other.id);
      const about = inertia + mass * squaredDistanceToAxis(other.position, part.joint.anchor, axis);
      if (isBeyond(other.id, part.id)) limb += about;
      else rest += about;
    }
    const moved = limb + rest > 0 ? (limb * rest) / (limb + rest) : 0;
    const stiffness = Math.min(maxStiffness, moved * response * response);
    gains.set(part.id, { stiffness, damping: 2 * Math.sqrt(stiffness * moved) });
  }
  return gains;
}

function unit(v: Vec3): Vec3 {
  const len = Math.hypot(...v);
  return len > 1e-9 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

function squaredDistanceToAxis(point: Vec3, origin: Vec3, axis: Vec3): number {
  const d = subVec3(point, origin);
  const along = d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2];
  return Math.max(0, d[0] ** 2 + d[1] ** 2 + d[2] ** 2 - along * along);
}
