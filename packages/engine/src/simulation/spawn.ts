import { capsuleHalfHeight, capsuleRadius, rotateVec, type Vec3 } from '../kinematics/bodyKinematics.js';
import type { RigidPart } from '../types.js';

/** Gap left under the lowest part so nothing starts touching the ground. */
export const SPAWN_CLEARANCE = 0.01;

/** Half-size of a part along each world axis, allowing for its orientation. */
export function partWorldHalfExtents(part: RigidPart): Vec3 {
  const [w, h, d] = part.dimensions;
  const y = rotateVec(part.rotation, [0, 1, 0]);
  if (part.shape === 'capsule') {
    const half = capsuleHalfHeight(part.dimensions);
    const radius = capsuleRadius(part.dimensions);
    return y.map((c) => Math.abs(c) * half + radius) as Vec3;
  }
  const x = rotateVec(part.rotation, [1, 0, 0]);
  const z = rotateVec(part.rotation, [0, 0, 1]);
  return [0, 1, 2].map(
    (i) => (Math.abs(x[i]!) * w + Math.abs(y[i]!) * h + Math.abs(z[i]!) * d) / 2,
  ) as Vec3;
}

/**
 * Stand a decoded body on the ground in its rest pose. Dropping it from a height let bodies
 * score by being flung on impact. `maxX` additionally keeps the body behind an obstacle.
 */
export function standOnGround(parts: RigidPart[], maxX = Infinity): RigidPart[] {
  let bottom = Infinity;
  let front = -Infinity;
  for (const part of parts) {
    const half = partWorldHalfExtents(part);
    bottom = Math.min(bottom, part.position[1] - half[1]);
    front = Math.max(front, part.position[0] + half[0]);
  }
  if (!Number.isFinite(bottom)) return parts;
  const dy = SPAWN_CLEARANCE - bottom;
  const dx = Math.min(0, maxX - front);
  const move = (p: Vec3): Vec3 => [p[0] + dx, p[1] + dy, p[2]];
  return parts.map((part) => ({
    ...part,
    position: move(part.position),
    joint: part.joint && { ...part.joint, anchor: move(part.joint.anchor) },
  }));
}
