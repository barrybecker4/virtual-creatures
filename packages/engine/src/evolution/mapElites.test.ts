import { describe, expect, it } from 'vitest';
import { createNodeEvaluator } from '../cli/nodeEvaluator.js';
import { createSeedCppn } from '../encodings/cppn.js';
import { asDevelopmental } from '../encodings/developmental/genome.js';
import { createSeedDevelopmental, type BodyPlanName } from '../encodings/developmental/seeds.js';
import { createSeedQuadruped, createSeedSnake } from '../encodings/directGraph.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { TournamentSelection } from '../operators/selection.js';
import { SubtreeCrossover } from '../operators/subtreeCrossover.js';
import { evaluateGenotype } from '../simulation/simulate.js';
import type { EncodingKind, EvolutionContext, Genotype, ScoredGenotype } from '../types.js';
import { createRng } from '../util/rng.js';
import { bodyTraits } from './bodyTraits.js';
import { inProcessEvaluator, type Evaluator } from './evaluator.js';
import { learnController } from './learning.js';
import { MapElitesAlgorithm, ZOO_DEFAULTS, type ArchiveSnapshot } from './mapElites.js';
import { limbKindsFor, nicheKey, nicheLabel, nicheOf } from './niches.js';
import { runEvolution, type EvolutionResumeState, type RunConfig } from './runner.js';

const grown = (plan: BodyPlanName, seed = 1) => createSeedDevelopmental(createRng(seed), 0, 'walk', 'linked', plan);
const scored = (genotype: Genotype, fit: number): ScoredGenotype => ({
  genotype,
  fitness: { genotypeId: genotype.id, scalarFitness: fit },
});
const ops = { mutation: new RandomMutation(), crossover: new SubtreeCrossover(), selection: new TournamentSelection(3) };
const ctx = (generation: number, seed = 1): EvolutionContext => ({
  runId: 'zoo',
  generation,
  populationHistory: [],
  taskDescription: '',
  taskId: 'walk',
  encoding: 'developmental',
  rhythm: 'linked',
  rng: createRng(seed),
});

describe('body traits', () => {
  it('reads limbs off known bodies', () => {
    for (let seed = 1; seed <= 12; seed++) {
      expect(bodyTraits(grown('starfish', seed)).layout).toBe('ring');
      const star = grown('starfish', seed);
      expect(bodyTraits(star).limbs).toBe(asDevelopmental(star).plan.arms);
      expect(bodyTraits(grown('crawler', seed)).layout).toBe('pairs');
      expect(bodyTraits(grown('centipede', seed)).limbs).toBeGreaterThan(8);
    }
    expect(bodyTraits(createSeedQuadruped(createRng(1)))).toMatchObject({ layout: 'pairs', limbs: 4 });
    expect(bodyTraits(createSeedSnake(createRng(1)))).toMatchObject({ layout: 'none', limbs: 0 });
  });

  it('measures slenderness', () => {
    expect(bodyTraits(grown('starfish')).slenderness).toBeLessThan(1.5);
    expect(bodyTraits(createSeedSnake(createRng(1))).slenderness).toBeGreaterThan(4);
  });

  it('gives every body a kind that is shown for its encoding, and a readable name', async () => {
    const rng = createRng(4);
    for (let i = 0; i < 60; i++) {
      let g = createSeedDevelopmental(rng, 0, i % 2 ? 'swim' : 'walk');
      for (let k = 0; k < 5; k++) g = await ops.mutation.mutate(g, ctx(3, i * 10 + k));
      expect(limbKindsFor('developmental').map((k) => k.id)).toContain(nicheOf(g).limbs);
    }
    expect(nicheOf(createSeedCppn(rng)).limbs).toMatch(/^blocks/);
    expect(nicheLabel({ limbs: 'pair-3', build: 'slender' })).toBe('Slender, 3–4 pairs');
  });

  it('does not change when a creature practises', async () => {
    for (const plan of ['crab', 'worm'] as const) {
      const g = grown(plan);
      const learned = await learnController(g, 4, (x) => evaluateGenotype(x, 'walk'));
      expect(bodyTraits(learned.genotype)).toEqual(bodyTraits(g));
    }
  });
});

describe('zoo of body kinds', () => {
  it('keeps the best of each kind and never swaps it for a worse one', () => {
    const zoo = new MapElitesAlgorithm();
    const rng = createRng(8);
    const best = new Map<string, number>();
    for (let round = 0; round < 30; round++) {
      const batch = Array.from({ length: 8 }, () => scored(createSeedDevelopmental(rng), rng() * 10));
      for (const s of batch) {
        const key = nicheKey(nicheOf(s.genotype));
        best.set(key, Math.max(best.get(key) ?? 0, s.fitness.scalarFitness));
      }
      zoo.ingest(batch, round);
      expect(new Map(zoo.snapshot().cells.map((c) => [nicheKey(c), c.fitness]))).toEqual(best);
    }
    expect(best.size).toBeGreaterThan(8);
  });

  it('gives weak kinds as fair a chance to breed as strong ones', async () => {
    const zoo = new MapElitesAlgorithm(false, {
      ...ZOO_DEFAULTS,
      pFittest: 0,
      improvingWeight: 0,
      newcomers: 0,
      crossoverRate: 0,
    });
    const plans = ['starfish', 'centipede', 'quadruped', 'crab'] as const;
    zoo.ingest(plans.map((p, i) => scored(grown(p, i + 1), 10 ** i)));
    const kinds = zoo.snapshot().occupied;
    const population = Array.from({ length: 400 }, () => zoo.winners()[0]!);
    const counts = new Map<string, number>();
    for (const child of await zoo.runGeneration(population, ops, ctx(9))) {
      counts.set(child.parentIds[0]!, (counts.get(child.parentIds[0]!) ?? 0) + 1);
    }
    expect(counts.size).toBe(kinds);
    for (const n of counts.values()) expect(Math.abs(n - 400 / kinds)).toBeLessThan(45);
  });

  it('tells each child the score of its own kind, not of its parent', async () => {
    const zoo = new MapElitesAlgorithm(true);
    zoo.ingest([scored(grown('starfish'), 9), scored(grown('centipede'), 2)]);
    const winners = new Map(zoo.snapshot().cells.map((c) => [nicheKey(c), c.fitness]));
    const bred = (await zoo.runGeneration(Array(60).fill(zoo.winners()[0]!), ops, ctx(1))).filter((g) => g.parentIds.length);
    for (const child of bred) expect(child.metadata!.scoreToBeat).toBe(winners.get(nicheKey(nicheOf(child))) ?? 0);
  });

  it('brings in newcomers of the encoding being evolved', async () => {
    const seeds = { cppn: createSeedCppn(createRng(1)), developmental: grown('crab'), 'direct-graph': createSeedSnake(createRng(1)) };
    for (const [encoding, seed] of Object.entries(seeds)) {
      const zoo = new MapElitesAlgorithm(false, { ...ZOO_DEFAULTS, newcomers: 0.5 });
      const population = Array(10).fill(scored(seed, 1));
      zoo.ingest(population);
      const next = await zoo.runGeneration(population, ops, { ...ctx(1, 77), encoding: encoding as EncodingKind });
      expect(new Set(next.map((g) => g.encoding))).toEqual(new Set([encoding]));
    }
  });

  it('breeds from the creatures the user starred', async () => {
    const zoo = new MapElitesAlgorithm(false, { ...ZOO_DEFAULTS, newcomers: 0, crossoverRate: 0 });
    const [liked, strong] = [scored(grown('crab'), 5), scored(grown('centipede'), 0)];
    liked.fitness.raw = { humanRating: 5 };
    strong.fitness.raw = { humanRating: 0 };
    zoo.ingest([scored(grown('centipede'), 50)]);
    const next = await zoo.runGeneration([liked, strong], ops, ctx(1));
    expect(next.some((g) => g.parentIds[0] === liked.genotype.id)).toBe(true);
    expect(zoo.winners()[0]!.fitness.scalarFitness).toBe(50);
  });

  it('files an archive saved with the old distance axes again by body', () => {
    const [star, crawler, rival] = [grown('starfish'), grown('crawler'), grown('starfish', 2)];
    const old = {
      binsPerDim: 10,
      axes: [{ name: 'Distance', range: [0, 8] }, { name: 'Limb count', range: [0, 20] }],
      cells: [
        { x: 1, y: 2, fitness: 3, behaviorDescriptor: [1, 2], genotype: star },
        { x: 5, y: 2, fitness: 7, behaviorDescriptor: [5, 2], genotype: rival },
        { x: 0, y: 4, fitness: 1, behaviorDescriptor: [0, 4], genotype: crawler },
      ],
      occupied: 3,
    } as unknown as ArchiveSnapshot;
    const zoo = new MapElitesAlgorithm();
    zoo.loadSnapshot(old);
    expect(nicheKey(nicheOf(star))).toBe(nicheKey(nicheOf(rival)));
    expect(zoo.winners().map((w) => w.genotype.id)).toEqual([rival.id, crawler.id]);
  });
});

describe('zoo runs', () => {
  const config: RunConfig = {
    taskId: 'walk',
    encoding: 'developmental',
    populationSize: 8,
    generations: 4,
    seed: 3,
    mutation: 'random',
    crossover: 'subtree',
    selection: 'tournament',
    algorithm: 'map-elites',
    learningTries: 2,
    rhythm: 'linked',
  };
  const outcome = async (c: Partial<RunConfig>) => {
    let cells: unknown;
    const bests: number[] = [];
    const run = await runEvolution({
      ...config,
      ...c,
      onGeneration: ({ archive, best }) => {
        cells = archive!.cells.map((x) => [nicheKey(x), x.fitness, x.genotype.id, x.improvedAt]).sort();
        bests.push(best.fitness.scalarFitness);
      },
    });
    return { cells, bests, best: run.best.genotype.id };
  };

  it('match between one thread and many, and the best never drops', async () => {
    const serial = await outcome({});
    expect(serial.bests).toEqual([...serial.bests].sort((a, b) => a - b));
    const evaluator = createNodeEvaluator(3);
    try {
      expect(await outcome({ evaluator })).toEqual(serial);
    } finally {
      evaluator.dispose();
    }
  }, 120_000);

  it('resume to the same zoo', async () => {
    const states: EvolutionResumeState[] = [];
    const whole = await outcome({ onCheckpoint: (s) => void states.push(JSON.parse(JSON.stringify(s))) });
    const resumed = await outcome({ resumeFrom: states[1]! });
    expect(resumed.cells).toEqual(whole.cells);
    expect(resumed.best).toBe(whole.best);
  }, 120_000);

  it('check jumpers and swimmers in finer time steps, over the same span of time', async () => {
    for (const task of ['jump', 'swim', 'walk']) {
      const creature = createSeedDevelopmental(createRng(3), 0, task, 'linked', 'starfish');
      const { fitness } = await inProcessEvaluator.retest(creature, task, 0.004);
      const exactly = (options: object) => evaluateGenotype(creature, task, { startLift: 0.004, ...options });
      const expected = task === 'walk' ? {} : { dt: 1 / 240, maxSteps: task === 'swim' ? 3600 : 2400 };
      expect(fitness.scalarFitness).toBe((await exactly(expected)).scalarFitness);
      if (task !== 'walk') expect(fitness.scalarFitness).not.toBe((await exactly({})).scalarFitness);
    }
  });

  it('judge a would-be winner by the middle of three starts', async () => {
    const lucky: Evaluator = {
      ...inProcessEvaluator,
      evaluate: async (genotype) => scored(genotype, 100),
      retest: async (genotype, _task, lift) => scored(genotype, lift < 0.005 ? 3 : 2),
    };
    const run = await runEvolution({ ...config, generations: 2, evaluator: lucky });
    expect(run.best.fitness).toMatchObject({ scalarFitness: 3, raw: { firstScore: 100 } });
  });
});
