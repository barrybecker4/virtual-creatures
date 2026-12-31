import { describe, expect, it } from 'vitest';
import { createSeedCppn } from '../encodings/cppn.js';
import { decode } from '../encodings/decode.js';
import { createWalkSeed } from '../encodings/directGraph.js';
import { RandomMutation } from '../operators/randomMutation.js';
import type { Genotype, RigidPart } from '../types.js';
import { createRng } from '../util/rng.js';
import { evaluateGenotype } from './simulate.js';
import { partWorldHalfExtents, SPAWN_CLEARANCE, standOnGround } from './spawn.js';
import { CLIMB_STAIRS_START_X, climbTask } from './tasks.js';

const KINDS = ['monopod', 'biped', 'quad', 'hexapod', 'octopod', 'snake', 'crawler'] as const;

async function mutants(count: number): Promise<Genotype[]> {
  const mutation = new RandomMutation();
  const out: Genotype[] = [];
  for (let s = 1; s <= count; s++) {
    const rng = createRng(s);
    let g = createWalkSeed(rng);
    for (let generation = 0; generation < 8; generation++) {
      g = await mutation.mutate(g, {
        runId: 'spawn',
        generation,
        populationHistory: [],
        taskDescription: '',
        taskId: 'walk',
        rng,
      });
    }
    out.push(g);
  }
  return out;
}

const bottom = (parts: RigidPart[]) =>
  Math.min(...parts.map((p) => p.position[1] - partWorldHalfExtents(p)[1]));
const front = (parts: RigidPart[]) =>
  Math.max(...parts.map((p) => p.position[0] + partWorldHalfExtents(p)[0]));

describe('standOnGround', () => {
  it('rests every body just above the ground without changing its pose', async () => {
    const bodies = [
      ...KINDS.map((k) => createWalkSeed(createRng(1), 0, k)),
      createSeedCppn(createRng(1)),
      ...(await mutants(20)),
    ];
    for (const g of bodies) {
      const before = decode(g).bodyPlan.parts;
      const after = standOnGround(before);
      expect(bottom(after)).toBeCloseTo(SPAWN_CLEARANCE, 6);
      const dy = after[0]!.position[1] - before[0]!.position[1];
      after.forEach((p, i) => {
        expect(p.position[1] - before[i]!.position[1]).toBeCloseTo(dy, 6);
        if (p.joint) expect(p.joint.anchor[1] - before[i]!.joint!.anchor[1]).toBeCloseTo(dy, 6);
      });
    }
  });

  it('uses the oriented size of tilted parts', () => {
    const tilt = Math.PI / 4;
    const part: RigidPart = {
      id: 'a',
      shape: 'box',
      dimensions: [0.2, 1, 0.2],
      position: [0, 5, 0],
      rotation: [0, 0, Math.sin(tilt / 2), Math.cos(tilt / 2)],
      neurons: [],
    };
    expect(partWorldHalfExtents(part)[1]).toBeCloseTo(0.6 * Math.SQRT1_2, 6);
  });

  it('keeps climbers clear of the first stair', async () => {
    for (const g of await mutants(20)) {
      const parts = standOnGround(decode(g).bodyPlan.parts, climbTask.spawnMaxX);
      expect(front(parts)).toBeLessThan(CLIMB_STAIRS_START_X);
    }
  });
});

describe('land starts', () => {
  it('does not fling crawlers on landing', async () => {
    for (let s = 1; s <= 12; s++) {
      const g = createWalkSeed(createRng(s), 0, 'crawler');
      const { raw } = await evaluateGenotype(g, 'jump', { maxSteps: 240 });
      expect(raw!.heightGain).toBeLessThan(0.2);
    }
  }, 30_000);

  it('gives a motionless body no jump score', async () => {
    const g = createWalkSeed(createRng(2), 0, 'biped');
    for (const node of Object.values((g.data as { nodes: Record<string, { neurons: unknown[] }> }).nodes)) {
      node.neurons = [];
    }
    const result = await evaluateGenotype(g, 'jump', { maxSteps: 240 });
    expect(result.scalarFitness).toBeLessThan(0.05);
  }, 30_000);

  it('keeps every part of mutated bodies above the ground', async () => {
    for (const g of await mutants(12)) {
      const { replay } = await evaluateGenotype(g, 'walk', { maxSteps: 240, recordReplay: true });
      for (const frame of replay!) {
        for (const p of frame.parts) expect(p.position[1]).toBeGreaterThan(-0.02);
      }
    }
  }, 30_000);
});
