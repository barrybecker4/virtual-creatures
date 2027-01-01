import { expect, it } from 'vitest';
import { createRng } from '../util/rng.js';
import { describeRhythm } from './describeRhythm.js';
import { asDirectGraph, createSeedDirectGraph, createWalkSeed } from './directGraph.js';
import { applyGait, linkedDrive, withRhythm } from './rhythmGenes.js';

it('puts a gait into words', () => {
  const rng = createRng(1);
  const quad = withRhythm(createWalkSeed(rng, 0, 'quad'), 'sensing', rng);
  const data = asDirectGraph(quad);
  applyGait(data, 'alternate', rng);
  expect(describeRhythm(quad)).toMatch(/^[\d.]+ beats per second, limbs alternate$/);
  applyGait(data, 'together', rng);
  linkedDrive(data.nodes[data.nodes[data.rootId]!.children[0]!.childNodeId]!)!.rollOffset = 1;
  expect(describeRhythm(quad)).toMatch(/limbs move together, senses tilt$/);

  const snake = withRhythm(createWalkSeed(rng, 0, 'snake'), 'linked', rng);
  for (const n of Object.values(asDirectGraph(snake).nodes)) Object.assign(linkedDrive(n) ?? {}, { delay: 0.6 });
  expect(describeRhythm(snake)).toMatch(/a wave runs out along each limb/);
  expect(describeRhythm(createSeedDirectGraph(rng))).toBeUndefined();
});
