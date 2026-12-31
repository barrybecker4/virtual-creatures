import { describe, expect, it } from 'vitest';
import {
  addVec3,
  localToWorld,
  mulQuat,
  quatInverse,
  subVec3,
  worldToLocal,
  type Quat,
} from '../kinematics/bodyKinematics.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { simulate } from '../simulation/simulate.js';
import { getTask } from '../simulation/tasks.js';
import type { EvolutionContext, Genotype, RigidPart } from '../types.js';
import { createRng } from '../util/rng.js';
import { decode } from './decode.js';
import { asDirectGraph, createSwimSeed, createWalkSeed } from './directGraph.js';

const SEEDS: Array<[string, (seed: number) => Genotype]> = [
  ...(['monopod', 'biped', 'quad', 'hexapod', 'octopod', 'snake', 'crawler'] as const).map(
    (k): [string, (seed: number) => Genotype] => [`walk ${k}`, (s) => createWalkSeed(createRng(s), 0, k)],
  ),
  ...(['finned', 'tail', 'dual-paddle', 'asym'] as const).map(
    (k): [string, (seed: number) => Genotype] => [`swim ${k}`, (s) => createSwimSeed(createRng(s), 0, k)],
  ),
];

/** Distance from a part's hinge to the nearest point of that part's surface. */
function hingeGap(part: RigidPart): number {
  const local = worldToLocal(part.rotation, subVec3(part.joint!.anchor, part.position)).map(Math.abs);
  const [w, h, d] = part.dimensions;
  if (part.shape === 'capsule') {
    const radius = Math.max(w, d) / 2;
    const halfHeight = Math.max(0.05, h / 2 - radius);
    return Math.abs(Math.hypot(local[0]!, Math.max(0, local[1]! - halfHeight), local[2]!) - radius);
  }
  const outside = [local[0]! - w / 2, local[1]! - h / 2, local[2]! - d / 2];
  const deepest = Math.max(...outside);
  return deepest > 0 ? Math.hypot(...outside.map((x) => Math.max(0, x))) : -deepest;
}

function attachedParts(genotype: Genotype): RigidPart[] {
  return decode(genotype).bodyPlan.parts.filter((p) => p.joint);
}

/** Angle between two orientations, in radians. */
function angleBetween(a: Quat, b: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(mulQuat(quatInverse(a), b)[3])));
}

describe('limb attachment', () => {
  it.each(SEEDS)('%s limbs start at their hinge and point away from it', (_name, make) => {
    for (let s = 1; s <= 5; s++) {
      for (const part of attachedParts(make(s))) {
        expect(hingeGap(part)).toBeLessThan(0.01);
        // Distal end is local -Y, so stepping that way from the centre moves off the hinge
        const tip = addVec3(part.position, localToWorld(part.rotation, [0, -part.dimensions[1] / 2, 0]));
        const reach = Math.hypot(...subVec3(tip, part.joint!.anchor));
        expect(reach).toBeGreaterThan(part.dimensions[1] * 0.95);
      }
    }
  });

  it.each(['walk', 'swim'])('%s limbs stay attached after 10 random mutations', async (taskId) => {
    const mutation = new RandomMutation();
    for (let s = 1; s <= 20; s++) {
      const rng = createRng(s);
      let g = taskId === 'swim' ? createSwimSeed(rng) : createWalkSeed(rng);
      for (let generation = 0; generation < 10; generation++) {
        const ctx: EvolutionContext = {
          runId: 'attach',
          generation,
          populationHistory: [],
          taskDescription: '',
          taskId,
          rng,
        };
        g = await mutation.mutate(g, ctx);
      }
      for (const part of attachedParts(g)) expect(hingeGap(part)).toBeLessThan(0.01);
    }
  });

  it.each(SEEDS)('%s holds its decoded pose when motors are idle', async (_name, make) => {
    const genotype = make(1);
    const data = asDirectGraph(genotype);
    for (const node of Object.values(data.nodes)) {
      node.neurons = [];
      node.joint.limits = [-1, 1]; // idle motors rest mid-range: keep that at the decoded pose
      // Turned limbs are the case where the joint would snap a rotated body straight
      for (const edge of node.children) edge.transform.rotation = [0, 0, Math.sin(0.2), Math.cos(0.2)];
    }
    const phenotype = decode(genotype);
    const { parts } = phenotype.bodyPlan;
    const result = await simulate({
      phenotype,
      task: getTask('swim'), // mid-water start: land creatures touch the ground within a few steps
      genotypeId: genotype.id,
      maxSteps: 5,
      recordReplay: true,
      replayStride: 1,
    });
    expect(result.raw!.jointError).toBeLessThan(0.005);
    for (const frame of result.replay!) {
      parts.forEach((part, i) => {
        if (!part.parentId) return;
        const parent = parts.findIndex((p) => p.id === part.parentId);
        const rest = mulQuat(quatInverse(parts[parent]!.rotation), part.rotation);
        const now = mulQuat(quatInverse(frame.parts[parent]!.rotation), frame.parts[i]!.rotation);
        expect(angleBetween(rest, now)).toBeLessThan(0.05);
      });
    }
  });

  it('bends every seed limb rather than twisting it about its own length', () => {
    for (const [, make] of SEEDS) {
      for (const part of attachedParts(make(1))) expect(Math.abs(part.joint!.axis[1])).toBeLessThan(0.1);
    }
  });
});
