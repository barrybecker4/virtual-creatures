import { describe, expect, it } from 'vitest';
import { createSeedDirectGraph } from '../encodings/directGraph.js';
import { createRng } from '../util/rng.js';
import { evaluatePopulation, runEvolution, seedPopulation } from './runner.js';

describe('runEvolution resume', () => {
  it('continues from a checkpoint without re-evaluating completed gens', async () => {
    const seed = 7;
    const popSize = 4;
    const rng = createRng(seed);
    const genotypes = seedPopulation('direct-graph', popSize, rng, 'walk');
    const scored = await evaluatePopulation(genotypes, 'walk', { concurrency: 2 });
    const history = [scored.map((p) => ({ ...p.fitness, replay: undefined }))];
    const rngState = rng.getState();

    // Breed next pop with a short run's algorithm by doing one full gen then resume
    let evaluated: number[] = [];
    const first = await runEvolution({
      taskId: 'walk',
      encoding: 'direct-graph',
      populationSize: popSize,
      generations: 2,
      seed,
      mutation: 'random',
      crossover: 'subtree',
      selection: 'tournament',
      algorithm: 'generational',
      concurrency: 2,
      onGeneration: ({ generation }) => {
        evaluated.push(generation);
      },
    });
    expect(evaluated).toEqual([0, 1]);
    expect(first.finalPopulation.length).toBe(popSize);

    evaluated = [];
    let checkpoints = 0;
    const resumed = await runEvolution({
      taskId: 'walk',
      encoding: 'direct-graph',
      populationSize: popSize,
      generations: 3,
      seed,
      mutation: 'random',
      crossover: 'subtree',
      selection: 'tournament',
      algorithm: 'generational',
      concurrency: 2,
      resumeFrom: {
        runId: 'resume-test',
        nextGeneration: 1,
        genotypes: scored.map((s) => s.genotype),
        populationHistory: history,
        rngState,
      },
      onCheckpoint: () => {
        checkpoints += 1;
      },
      onGeneration: ({ generation }) => {
        evaluated.push(generation);
      },
    });
    expect(evaluated).toEqual([1, 2]);
    expect(checkpoints).toBeGreaterThanOrEqual(1);
    expect(resumed.finalPopulation.length).toBe(popSize);
  });

  it('createRng getState round-trips', () => {
    const a = createRng(99);
    a();
    a();
    const state = a.getState();
    const b = createRng(state);
    expect(b()).toBe(a());
  });
});
