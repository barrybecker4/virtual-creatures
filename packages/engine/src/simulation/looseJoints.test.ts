import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Genotype } from '../types.js';
import { evaluateGenotype } from './simulate.js';

// Creatures evolved to exploit joints that had not settled within a step. They scored 26 (swim)
// and 3.5 (walk) with a lighter solver; stepped finely, they really manage about 1 each.
const cheats = JSON.parse(
  readFileSync(new URL('./fixtures/looseJointExploits.json', import.meta.url), 'utf8'),
) as { swimmer: Genotype; walker: Genotype };

it('gives no free speed to a swimmer that shakes its joints loose', async () => {
  const { raw } = await evaluateGenotype(cheats.swimmer, 'swim', { recordReplay: false });
  expect(raw!.distance).toBeLessThan(5);
});

it('gives no free speed to a walker that shakes its joints loose', async () => {
  const { scalarFitness } = await evaluateGenotype(cheats.walker, 'walk', { recordReplay: false });
  expect(scalarFitness).toBeLessThan(2);
});
