import { describe, expect, it } from 'vitest';
import { createNodeEvaluator } from '../cli/nodeEvaluator.js';
import { createSeedCppn } from '../encodings/cppn.js';
import { createImmigrantSeed } from '../encodings/directGraph.js';
import { evaluateGenotype } from '../simulation/simulate.js';
import type { FitnessResult, Genotype } from '../types.js';
import { createRng } from '../util/rng.js';
import { sameBody } from './bodyAge.js';
import { inProcessEvaluator } from './evaluator.js';
import { canLearn, learnController, type LearningRecord } from './learning.js';
import { evaluatePopulation, runEvolution, type EvolutionResumeState, type RunConfig } from './runner.js';

const swimmer = (seed: number): Genotype => createImmigrantSeed(createRng(seed), 'swim', 0);

/** Stand-in for the simulator that scores a genotype by a formula. */
const scoreBy = (f: (g: Genotype) => number) => async (g: Genotype): Promise<FitnessResult> => ({
  genotypeId: g.id,
  scalarFitness: f(g),
});

describe('learnController', () => {
  it('improves movement without touching the body, the id or the original', async () => {
    let improved = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const born = swimmer(seed);
      const copy = structuredClone(born);
      const before = await evaluateGenotype(born, 'swim', { recordReplay: false });
      const learned = await inProcessEvaluator.evaluate(born, 'swim', 8);

      expect(learned.fitness.scalarFitness).toBeGreaterThanOrEqual(before.scalarFitness);
      if (learned.fitness.scalarFitness > before.scalarFitness) improved += 1;
      expect(sameBody(learned.genotype, born)).toBe(true);
      expect(learned.genotype.id).toBe(born.id);
      expect(born).toEqual(copy);
      expect(learned.genotype.metadata?.learning).toEqual({
        tries: 8,
        before: before.scalarFitness,
        after: learned.fitness.scalarFitness,
      });
      // The tuned controller is in the genotype, so it earns the same score on its own
      const again = await evaluateGenotype(learned.genotype, 'swim', { recordReplay: false });
      expect(again.scalarFitness).toBe(learned.fitness.scalarFitness);
    }
    expect(improved).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('keeps the controller it was born with when nothing beats it', async () => {
    const born = swimmer(2);
    const neurons = JSON.stringify(born.data);
    const learned = await learnController(
      born,
      12,
      scoreBy((g) => (JSON.stringify(g.data) === neurons ? 1 : 0)),
    );
    expect(learned.fitness.scalarFitness).toBe(1);
    expect(learned.genotype.data).toEqual(born.data);
  });

  it('keeps every controller value inside the range evolution uses', async () => {
    let tick = 0;
    const learned = await learnController(swimmer(3), 60, scoreBy(() => tick++));
    const data = learned.genotype.data as { nodes: Record<string, { neurons: Record<string, number>[] }> };
    for (const node of Object.values(data.nodes)) {
      for (const n of node.neurons) {
        for (const v of Object.values(n)) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true);
        if (n.frequency !== undefined) expect(n.frequency).toBeLessThanOrEqual(1.6);
        if (n.dutyCycle !== undefined) expect(n.dutyCycle).toBeGreaterThanOrEqual(0.15);
      }
    }
  });

  it('stops early on a body that stays far behind its parent', async () => {
    let runs = 0;
    const poor = swimmer(1);
    poor.metadata = { ...poor.metadata, parentFitness: 10 };
    const learned = await learnController(poor, 12, scoreBy(() => (runs++, 1)));
    expect(runs).toBe(3);
    expect(learned.genotype.metadata?.learning).toMatchObject({ tries: 2 });
    runs = 0;
    await learnController(poor, 12, scoreBy(() => (runs++, 6)));
    expect(runs).toBe(13);
  });

  it('spends exactly one simulation with learning off, or on a CPPN body', async () => {
    let runs = 0;
    const count = scoreBy(() => ++runs);
    const off = swimmer(1);
    expect((await learnController(off, 0, count)).genotype).toBe(off);
    const cppn = createSeedCppn(createRng(1));
    expect(canLearn(cppn)).toBe(false);
    expect((await learnController(cppn, 15, count)).genotype).toBe(cppn);
    expect(runs).toBe(2);
  });
});

describe('evolution with learning', () => {
  const config: RunConfig = {
    runId: 'learn',
    taskId: 'swim',
    encoding: 'direct-graph',
    populationSize: 6,
    generations: 3,
    seed: 5,
    mutation: 'random',
    crossover: 'subtree',
    selection: 'tournament',
    algorithm: 'generational',
    learningTries: 3,
  };

  it('gives the same run serially, on worker threads and after a resume', async () => {
    const checkpoints: EvolutionResumeState[] = [];
    const serial = await runEvolution({
      ...config,
      onCheckpoint: (state) => void checkpoints.push(structuredClone(state)),
    });
    const evaluator = createNodeEvaluator(3);
    try {
      const parallel = await runEvolution({ ...config, evaluator });
      expect(parallel.finalPopulation).toEqual(serial.finalPopulation);
      const resumed = await runEvolution({ ...config, evaluator, resumeFrom: checkpoints[0] });
      expect(resumed.finalPopulation).toEqual(serial.finalPopulation);
    } finally {
      evaluator.dispose();
    }
  }, 60_000);

  it('passes what a parent learned on to its offspring', async () => {
    const scored = await evaluatePopulation([swimmer(1)], 'swim', { learningTries: 6 });
    let bred: Genotype[] = [];
    await runEvolution({
      ...config,
      populationSize: 1,
      generations: 2,
      learningTries: 6,
      onCheckpoint: (s) => void (bred = s.genotypes),
      resumeFrom: {
        runId: 'r',
        nextGeneration: 0,
        genotypes: [swimmer(1)],
        populationHistory: [],
        rngState: 1,
      },
    });
    expect(bred[0]!.data).toEqual(scored[0]!.genotype.data);
  }, 30_000);

  it.each(['map-elites', 'novelty'] as const)('works with %s and never lowers a score', async (kind) => {
    const { finalPopulation } = await runEvolution({
      ...config,
      generations: 2,
      ...(kind === 'novelty' ? { selection: kind } : { algorithm: kind }),
    });
    for (const p of finalPopulation) {
      const learning = p.genotype.metadata?.learning as LearningRecord | undefined;
      if (learning) expect(learning.after).toBeGreaterThanOrEqual(learning.before);
    }
    expect(finalPopulation.some((p) => p.genotype.metadata?.learning)).toBe(true);
  }, 30_000);

  it('reports progress creature by creature', async () => {
    const seen: string[] = [];
    await runEvolution({
      ...config,
      generations: 1,
      learningTries: 0,
      onProgress: (p) => void seen.push(`${p.generation}:${p.done}/${p.total}`),
    });
    expect(seen).toEqual([1, 2, 3, 4, 5, 6].map((n) => `0:${n}/6`));
  });
});
