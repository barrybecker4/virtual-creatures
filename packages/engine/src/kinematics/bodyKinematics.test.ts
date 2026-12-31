import { describe, expect, it } from 'vitest';
import {
  anteriorChainOffset,
  attachOnParentSurface,
  computeChildAttachFrame,
  distalExtensionOffset,
  hingeToLocalAnchors,
  localPointToWorld,
  mirrorAttachPosition,
} from './bodyKinematics.js';

describe('bodyKinematics', () => {
  it('attachOnParentSurface pushes interior points outward', () => {
    const dims: [number, number, number] = [0.4, 0.3, 0.4];
    const snapped = attachOnParentSurface([0, 0, 0], dims);
    expect(Math.abs(snapped[1])).toBeGreaterThanOrEqual(dims[1] * 0.5);
  });

  it('distal and anterior offsets follow parent dimensions', () => {
    const dims: [number, number, number] = [0.2, 0.4, 0.2];
    expect(distalExtensionOffset(dims)).toEqual([0, -0.34, 0]);
    expect(anteriorChainOffset(dims)[0]).toBeCloseTo(-0.26);
  });

  it('mirrorAttachPosition flips Z with midplane guard', () => {
    expect(mirrorAttachPosition([0.1, -0.2, 0.01])[2]).toBe(-0.18);
    expect(mirrorAttachPosition([0.1, -0.2, 0.2])[2]).toBe(-0.2);
  });

  it('computeChildAttachFrame places COM past hinge', () => {
    const frame = computeChildAttachFrame({
      parentPosition: [0, 1, 0],
      parentRotation: [0, 0, 0, 1],
      parentDimensions: [0.4, 0.3, 0.4],
      localAttach: [0, -0.2, 0],
      edgeRotation: [0, 0, 0, 1],
      childShape: 'capsule',
      childDimensions: [0.1, 0.3, 0.1],
    });
    const hingeToCom = Math.hypot(
      frame.childComWorld[0] - frame.hingeWorld[0],
      frame.childComWorld[1] - frame.hingeWorld[1],
      frame.childComWorld[2] - frame.hingeWorld[2],
    );
    expect(hingeToCom).toBeGreaterThan(0.1);
    expect(frame.childComWorld[1]).toBeLessThan(frame.hingeWorld[1]);
  });

  it('hingeToLocalAnchors round-trips to the hinge world point', () => {
    const parentCom: [number, number, number] = [0, 1, 0];
    const parentRot: [number, number, number, number] = [0, 0, 0, 1];
    const childCom: [number, number, number] = [0, 0.7, 0];
    const childRot: [number, number, number, number] = [0, 0, 0, 1];
    const hingeWorld: [number, number, number] = [0, 0.85, 0];

    const anchors = hingeToLocalAnchors({
      parentCom,
      parentRotation: parentRot,
      childCom,
      childRotation: childRot,
      hingeWorld,
    });

    const w1 = localPointToWorld({ x: parentCom[0], y: parentCom[1], z: parentCom[2] }, parentRot, anchors.parent);
    const w2 = localPointToWorld({ x: childCom[0], y: childCom[1], z: childCom[2] }, childRot, anchors.child);
    expect(w1[0]).toBeCloseTo(hingeWorld[0], 5);
    expect(w1[1]).toBeCloseTo(hingeWorld[1], 5);
    expect(w2[0]).toBeCloseTo(hingeWorld[0], 5);
    expect(w2[1]).toBeCloseTo(hingeWorld[1], 5);
  });
});
