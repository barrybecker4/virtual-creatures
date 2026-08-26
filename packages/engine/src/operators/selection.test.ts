import { describe, expect, it } from 'vitest';
import { NoveltySearchSelection } from './selection.js';
import { createRng } from '../util/rng.js';
import type { EvolutionContext, ScoredGenotype } from '../types.js';

function ctx(seed = 1): EvolutionContext {
  return {
    runId: 'test',
    generation: 0,
    populationHistory: [],
    taskDescription: 'walk',
    taskId: 'walk',
    rng: createRng(seed),
  };
}

function fake(id: string, bd?: number[], fit = 0): ScoredGenotype {
  return {
    genotype: {
      id,
      encoding: 'direct-graph',
      data: { rootId: 'r', nodes: {} },
      parentIds: [],
      generation: 0,
    },
    fitness: { genotypeId: id, scalarFitness: fit, behaviorDescriptor: bd },
  };
}

function countById(picks: ScoredGenotype[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of picks) counts.set(p.genotype.id, (counts.get(p.genotype.id) ?? 0) + 1);
  return counts;
}

describe('NoveltySearchSelection', () => {
  it('prefers the behavioral outlier over a dense cluster', () => {
    const pop = [
      ...Array.from({ length: 9 }, (_, i) => fake(`c${i}`, [1 + i * 0.01, 0.1])),
      fake('outlier', [8, 0.9]),
    ];
    const sel = new NoveltySearchSelection(3, 3, 0);
    const counts = countById(sel.select(pop, 300, ctx(5)));
    const outlier = counts.get('outlier') ?? 0;
    for (const [id, c] of counts) {
      if (id !== 'outlier') expect(outlier).toBeGreaterThan(c);
    }
    // The outlier wins whenever it enters a tournament: P = 1-(9/10)^3 ≈ 27%,
    // so ~81 of 300 picks — far above the uniform-share baseline of 30
    expect(outlier).toBeGreaterThan(60);
  });

  it('normalizes descriptor dimensions so a large-unit axis cannot swamp a small one', () => {
    // Unnormalized, A/B (spread along the 0–12 distance axis) look most novel;
    // normalized, D (unique on the 0–1 gait axis) is the true outlier.
    const pop = [
      fake('A', [0, 0.1]),
      fake('B', [12, 0.1]),
      fake('C', [6, 0.1]),
      fake('D', [6, 0.9]),
    ];
    const sel = new NoveltySearchSelection(3, 3, 0);
    const counts = countById(sel.select(pop, 400, ctx(11)));
    const d = counts.get('D') ?? 0;
    expect(d).toBeGreaterThan(counts.get('A') ?? 0);
    expect(d).toBeGreaterThan(counts.get('B') ?? 0);
    expect(d).toBeGreaterThan(counts.get('C') ?? 0);
  });

  it('does not fall back to raw fitness when a descriptor is missing', () => {
    const pop = [
      fake('rich-no-bd', undefined, 1000),
      fake('a', [1, 0.1]),
      fake('b', [2, 0.2]),
      fake('c', [3, 0.3]),
      fake('d', [4, 0.4]),
      fake('e', [9, 0.9]),
    ];
    const sel = new NoveltySearchSelection(3, 3, 0);
    const counts = countById(sel.select(pop, 200, ctx(3)));
    // Previously novelty = scalarFitness (1000) → it won every tournament
    expect(counts.get('rich-no-bd') ?? 0).toBeLessThan(20);
  });

  it('archives behaviors and stops rewarding their rediscovery', () => {
    const cluster = Array.from({ length: 8 }, (_, i) => fake(`c${i}`, [0.5, 0.5]));
    const o1 = fake('o1', [0, 0]); // most novel on the first call
    const o2 = fake('o2', [0.9, 0.9]);
    const pop = [...cluster, o1, o2];
    const sel = new NoveltySearchSelection(3, 3, 0);

    const first = countById(sel.select(pop, 300, ctx(7)));
    expect(first.get('o1')! > first.get('o2')!).toBe(true);
    expect(sel.getArchiveSize()).toBe(1);

    // o1's behavior is now archived → same behavior scores lower novelty
    const second = countById(sel.select(pop, 300, ctx(8)));
    expect(second.get('o2')! > second.get('o1')!).toBe(true);
    expect(sel.getArchiveSize()).toBe(2);
  });

  it('caps the archive size', () => {
    const sel = new NoveltySearchSelection(3, 3, 1, 10);
    for (let g = 0; g < 20; g++) {
      const pop = Array.from({ length: 5 }, (_, i) => fake(`g${g}i${i}`, [g + i * 0.1, g]));
      sel.select(pop, 5, ctx(g + 1));
    }
    expect(sel.getArchiveSize()).toBeLessThanOrEqual(10);
  });

  it('handles empty and descriptor-free populations without crashing', () => {
    const sel = new NoveltySearchSelection();
    expect(sel.select([], 5, ctx(1))).toEqual([]);
    const noBd = [fake('x'), fake('y')];
    const picks = sel.select(noBd, 4, ctx(2));
    expect(picks).toHaveLength(4);
  });
});
