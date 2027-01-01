import { expect, it } from 'vitest';
import type { BodyNode, Genotype } from '../types.js';
import { evaluateGenotype } from './simulate.js';

/** A wide flat slab, lying on the ground or held up a few centimetres by two end blocks. */
function slab(legs: boolean): Genotype {
  const node = (id: string, dimensions: [number, number, number], children: BodyNode['children'] = []): BodyNode => ({
    id,
    shape: 'box',
    dimensions,
    joint: { type: 'fixed', limits: [-1, 1], axis: [0, 0, 1] },
    neurons: [],
    children,
  });
  const foot = (x: number): BodyNode['children'][number] => ({
    childNodeId: x < 0 ? 'back' : 'front',
    transform: { position: [x, -0.05, 0], rotation: [0, 0, 0, 1] },
  });
  return {
    id: 'slab',
    encoding: 'direct-graph',
    data: {
      rootId: 'slab',
      nodes: {
        slab: node('slab', [1, 0.1, 0.5], legs ? [foot(-0.4), foot(0.4)] : []),
        back: node('back', [0.3, 0.1, 0.5]),
        front: node('front', [0.3, 0.1, 0.5]),
      },
    },
    parentIds: [],
    generation: 0,
  };
}

it('counts a body as dragging its belly only when it touches the ground', async () => {
  const lying = (await evaluateGenotype(slab(false), 'walk')).raw!;
  expect(lying.torsoGroundFraction).toBeGreaterThan(0.95);

  const raised = (await evaluateGenotype(slab(true), 'walk')).raw!;
  expect(raised.height).toBeLessThan(0.2); // low enough that height alone would mislead
  expect(raised.torsoGroundFraction).toBe(0);
  expect(raised.meanLimbContactCount).toBeGreaterThan(1.9);
  expect(raised.contactFlipRate).toBeLessThan(0.01); // just the landing
});
