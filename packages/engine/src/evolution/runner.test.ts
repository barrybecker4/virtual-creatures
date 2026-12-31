import { describe, expect, it } from 'vitest';
import { createSeedDirectGraph } from '../encodings/directGraph.js';
import { createRng } from '../util/rng.js';
import { seedPopulation } from './runner.js';

describe('seedPopulation elite mix', () => {
  it('uses only fresh seeds when eliteFraction is 0', () => {
    const rng = createRng(1);
    const elites = [createSeedDirectGraph(createRng(2), 0, 'walker')];
    const pop = seedPopulation('direct-graph', 8, rng, 'walk', {
      eliteFraction: 0,
      seedElites: elites,
    });
    expect(pop).toHaveLength(8);
    expect(pop.every((g) => !g.metadata?.seededFromElite)).toBe(true);
  });

  it('samples elites with replacement when fraction is 1 and pool is smaller than n', () => {
    const rng = createRng(3);
    const elites = [
      createSeedDirectGraph(createRng(4), 0, 'walker'),
      createSeedDirectGraph(createRng(5), 0, 'walker'),
    ];
    const pop = seedPopulation('direct-graph', 6, rng, 'walk', {
      eliteFraction: 1,
      seedElites: elites,
    });
    expect(pop).toHaveLength(6);
    const fromElite = pop.filter((g) => g.metadata?.seededFromElite);
    // With replacement: all 6 can be elite clones once the pool is exhausted
    expect(fromElite).toHaveLength(6);
    expect(fromElite.every((g) => !elites.some((e) => e.id === g.id))).toBe(true);
    expect(fromElite.every((g) => g.parentIds.length === 1)).toBe(true);
  });

  it('mixes ~50% elites when enough elites are available', () => {
    const rng = createRng(7);
    const elites = Array.from({ length: 10 }, (_, i) =>
      createSeedDirectGraph(createRng(100 + i), 0, 'walker'),
    );
    const pop = seedPopulation('direct-graph', 10, rng, 'walk', {
      eliteFraction: 0.5,
      seedElites: elites,
    });
    expect(pop).toHaveLength(10);
    const fromElite = pop.filter((g) => g.metadata?.seededFromElite);
    expect(fromElite).toHaveLength(5);
    expect(pop.filter((g) => !g.metadata?.seededFromElite)).toHaveLength(5);
    for (const g of fromElite) {
      expect(elites.some((e) => e.id === g.id)).toBe(false);
      expect(elites.some((e) => e.id === g.parentIds[0])).toBe(true);
    }
  });

  it('makes seeded elites earn their score again instead of trusting stored ones', () => {
    const elite = createSeedDirectGraph(createRng(4), 0, 'walker');
    elite.metadata = {
      ...elite.metadata,
      parentFitness: 13,
      lineageBest: 13,
      lineagePeakFitness: 13,
      elitePreserved: true,
    };
    const [seeded] = seedPopulation('direct-graph', 1, createRng(3), 'walk', {
      eliteFraction: 1,
      seedElites: [elite],
    });
    expect(seeded!.metadata).toMatchObject({ seededFromElite: true });
    for (const key of ['parentFitness', 'lineageBest', 'lineagePeakFitness', 'elitePreserved']) {
      expect(seeded!.metadata).not.toHaveProperty(key);
    }
    expect(elite.metadata.lineageBest).toBe(13);
  });

  it('behaves like fresh seeds when the elite pool is empty', () => {
    const rng = createRng(9);
    const pop = seedPopulation('direct-graph', 4, rng, 'walk', {
      eliteFraction: 0.5,
      seedElites: [],
    });
    expect(pop).toHaveLength(4);
    expect(pop.every((g) => !g.metadata?.seededFromElite)).toBe(true);
  });
});
