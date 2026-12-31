import { describe, expect, it } from 'vitest';
import { createWalkSeed } from '../encodings/directGraph.js';
import { RandomMutation } from '../operators/randomMutation.js';
import type { RigidPart } from '../types.js';
import { createRng } from '../util/rng.js';
import { motorGainsByPart } from './motorGains.js';
import { evaluateGenotype } from './simulate.js';

function twoParts(limbLength: number): RigidPart[] {
  const base = { rotation: [0, 0, 0, 1] as [number, number, number, number], neurons: [] };
  return [
    { ...base, id: 'torso', shape: 'box', dimensions: [0.5, 0.2, 0.3], position: [0, 1, 0] },
    {
      ...base,
      id: 'limb',
      shape: 'box',
      dimensions: [0.1, limbLength, 0.1],
      position: [0, 0.9 - limbLength / 2, 0],
      parentId: 'torso',
      joint: { type: 'hinge', limits: [-1, 1], axis: [0, 0, 1], anchor: [0, 0.9, 0] },
    },
  ];
}

function limbGains(limbLength: number, water = false, density = 1) {
  const parts = twoParts(limbLength);
  const massOf = (id: string) => {
    const [w, h, d] = parts.find((p) => p.id === id)!.dimensions;
    const mass = w * h * d * density;
    return { mass, inertia: (mass * (w * w + h * h + d * d)) / 18 };
  };
  return motorGainsByPart(parts, massOf, water).get('limb')!;
}

describe('motorGainsByPart', () => {
  it('drives bigger limbs harder and tiny limbs gently', () => {
    expect(limbGains(0.4).stiffness).toBeGreaterThan(limbGains(0.1).stiffness * 5);
    expect(limbGains(0.1).stiffness).toBeGreaterThan(0);
  });

  it('caps the strength of heavy limbs', () => {
    expect(limbGains(1.5, true, 1000).stiffness).toBe(16);
    expect(limbGains(1.5, false, 1000).stiffness).toBe(20);
  });
});

describe('walkers with scaled motors', () => {
  it('rarely blow up after 10 random mutations, yet still swing their limbs', async () => {
    const mutation = new RandomMutation();
    let blownUp = 0;
    let articulation = 0;
    const count = 40;
    for (let s = 1; s <= count; s++) {
      const rng = createRng(s);
      let g = createWalkSeed(rng);
      for (let generation = 0; generation < 10; generation++) {
        g = await mutation.mutate(g, {
          runId: 'motors',
          generation,
          populationHistory: [],
          taskDescription: '',
          taskId: 'walk',
          rng,
        });
      }
      const { raw } = await evaluateGenotype(g, 'walk', { maxSteps: 200 });
      blownUp += raw!.exploded!;
      articulation += raw!.meanHingeExcursion! / count;
    }
    expect(blownUp).toBeLessThanOrEqual(4);
    expect(articulation).toBeGreaterThan(0.8);
  }, 30_000);
});
