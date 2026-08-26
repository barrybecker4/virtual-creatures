import { createSeedCppn } from '../encodings/cppn.js';
import { createSeedDirectGraph } from '../encodings/directGraph.js';
import { MapElitesAlgorithm, SimpleGenerationalGA, type ArchiveSnapshot } from '../evolution/algorithms.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { NoveltySearchSelection, TournamentSelection } from '../operators/selection.js';
import { SubtreeCrossover } from '../operators/subtreeCrossover.js';
import { evaluateGenotype } from '../simulation/simulate.js';
import { getTask } from '../simulation/tasks.js';
import { applyHumanRatings } from '../operators/humanFitness.js';
import type {
  CrossoverStrategy,
  EncodingKind,
  EvolutionAlgorithm,
  EvolutionContext,
  FitnessResult,
  Genotype,
  MutationStrategy,
  ScoredGenotype,
  SelectionStrategy,
} from '../types.js';
import { createRng, uuid } from '../util/rng.js';
import {
  HttpEvolutionLLMClient,
  LLMGuidedCrossover,
  LLMGuidedMutation,
  ScheduledMutation,
} from '../llm/llmGuided.js';

export interface RunConfig {
  runId?: string;
  taskId: string;
  encoding: EncodingKind;
  populationSize: number;
  generations: number;
  seed?: number;
  mutation: 'random' | 'llm-guided' | 'scheduled';
  crossover: 'subtree' | 'llm-guided';
  selection: 'tournament' | 'novelty';
  algorithm: 'generational' | 'map-elites';
  /** Pause after each generation for Picbreeder-style ratings. */
  interactive?: boolean;
  llmBaseUrl?: string;
  recordBestReplay?: boolean;
  onGeneration?: (info: {
    generation: number;
    population: ScoredGenotype[];
    best: ScoredGenotype;
    archive?: ArchiveSnapshot;
  }) => void | Promise<void>;
  /** Interactive mode: called after each generation except the last. */
  onAwaitHuman?: (info: {
    generation: number;
    population: ScoredGenotype[];
  }) => Promise<{ ratings: Record<string, number>; blend: number } | 'stop'>;
  /** Cap parallel evaluations */
  concurrency?: number;
  /** Fraction of gen-0 drawn from `seedElites` (0–1). Default 0. */
  eliteFraction?: number;
  /** Prior elites to mix into the starting population. */
  seedElites?: Genotype[];
}

export function resolveStrategies(config: RunConfig): {
  mutation: MutationStrategy;
  crossover: CrossoverStrategy;
  selection: SelectionStrategy;
  algorithm: EvolutionAlgorithm;
} {
  const random = new RandomMutation();
  const subtree = new SubtreeCrossover();
  let mutation: MutationStrategy = random;
  let crossover: CrossoverStrategy = subtree;

  if (config.mutation === 'llm-guided' || config.mutation === 'scheduled') {
    const client = new HttpEvolutionLLMClient(config.llmBaseUrl ?? 'http://127.0.0.1:8791');
    const llmMut = new LLMGuidedMutation(client, random);
    mutation =
      config.mutation === 'scheduled' ? new ScheduledMutation(llmMut, random) : llmMut;
  }

  if (config.crossover === 'llm-guided') {
    const client = new HttpEvolutionLLMClient(config.llmBaseUrl ?? 'http://127.0.0.1:8791');
    crossover = new LLMGuidedCrossover(client, subtree);
  }

  const selection: SelectionStrategy =
    config.selection === 'novelty' ? new NoveltySearchSelection() : new TournamentSelection(3);

  const task = getTask(config.taskId);
  const algorithm: EvolutionAlgorithm =
    config.algorithm === 'map-elites'
      ? new MapElitesAlgorithm(task.behaviorSpace)
      : new SimpleGenerationalGA();

  return { mutation, crossover, selection, algorithm };
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]!, i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

export async function evaluatePopulation(
  genotypes: Genotype[],
  taskId: string,
  opts?: { concurrency?: number; recordBestReplay?: boolean },
): Promise<ScoredGenotype[]> {
  const concurrency = opts?.concurrency ?? 4;
  const fitnesses = await mapPool(genotypes, concurrency, (g) =>
    evaluateGenotype(g, taskId, { recordReplay: false }),
  );
  const scored: ScoredGenotype[] = genotypes.map((g, i) => ({
    genotype: g,
    fitness: fitnesses[i]!,
  }));

  if (opts?.recordBestReplay && scored.length) {
    const best = scored.reduce((a, b) =>
      a.fitness.scalarFitness >= b.fitness.scalarFitness ? a : b,
    );
    const withReplay = await evaluateGenotype(best.genotype, taskId, {
      recordReplay: true,
    });
    best.fitness = withReplay;
  }

  return scored;
}

function cloneEliteSeed(elite: Genotype, rng: () => number): Genotype {
  const clone = structuredClone(elite);
  const originalId = elite.id;
  return {
    ...clone,
    id: uuid(rng),
    generation: 0,
    parentIds: [originalId],
    metadata: { ...clone.metadata, seededFromElite: true },
  };
}

function pickEliteSlots(
  elites: Genotype[],
  count: number,
  rng: () => number,
): Genotype[] {
  if (count <= 0 || elites.length === 0) return [];
  const out: Genotype[] = [];
  const pool = [...elites];
  // Sample without replacement while the pool has unused elites
  while (out.length < count && pool.length > 0) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]!);
  }
  // With replacement if we still need more
  while (out.length < count) {
    out.push(elites[Math.floor(rng() * elites.length)]!);
  }
  return out;
}

export function seedPopulation(
  encoding: EncodingKind,
  n: number,
  rng: () => number,
  taskId = 'walk',
  opts?: { eliteFraction?: number; seedElites?: Genotype[] },
): Genotype[] {
  const variant = taskId === 'swim' ? 'swimmer' : 'walker';
  const fraction = Math.max(0, Math.min(1, opts?.eliteFraction ?? 0));
  const elites = opts?.seedElites ?? [];
  const eliteCount =
    elites.length === 0 || fraction <= 0 ? 0 : Math.min(n, Math.round(n * fraction));

  const out: Genotype[] = [];
  for (const elite of pickEliteSlots(elites, eliteCount, rng)) {
    out.push(cloneEliteSeed(elite, rng));
  }
  while (out.length < n) {
    out.push(
      encoding === 'cppn' ? createSeedCppn(rng, 0) : createSeedDirectGraph(rng, 0, variant),
    );
  }
  return out;
}

export async function runEvolution(config: RunConfig): Promise<{
  runId: string;
  history: FitnessResult[][];
  finalPopulation: ScoredGenotype[];
  best: ScoredGenotype;
}> {
  const rng = createRng(config.seed ?? 42);
  const runId = config.runId ?? uuid(rng);
  const task = getTask(config.taskId);
  const ops = resolveStrategies(config);

  let genotypes = seedPopulation(config.encoding, config.populationSize, rng, config.taskId, {
    eliteFraction: config.eliteFraction,
    seedElites: config.seedElites,
  });
  const history: FitnessResult[][] = [];
  let population: ScoredGenotype[] = [];

  for (let gen = 0; gen < config.generations; gen++) {
    population = await evaluatePopulation(genotypes, config.taskId, {
      concurrency: config.concurrency ?? 4,
      recordBestReplay:
        !!config.recordBestReplay && (config.interactive || gen === config.generations - 1),
    });
    history.push(population.map((p) => ({ ...p.fitness, replay: undefined })));

    const best = population.reduce((a, b) =>
      a.fitness.scalarFitness >= b.fitness.scalarFitness ? a : b,
    );

    let archive: ArchiveSnapshot | undefined;
    if (ops.algorithm instanceof MapElitesAlgorithm) {
      ops.algorithm.ingest(population);
      archive = ops.algorithm.snapshot();
    }

    await config.onGeneration?.({ generation: gen, population, best, archive });

    if (gen === config.generations - 1) break;

    if (config.interactive) {
      const decision = await config.onAwaitHuman?.({ generation: gen, population });
      if (!decision || decision === 'stop') break;
      population = applyHumanRatings(population, decision.ratings, decision.blend);
    }

    const ctx: EvolutionContext = {
      runId,
      generation: gen,
      populationHistory: history,
      taskDescription: task.description,
      taskId: config.taskId,
      rng,
    };
    genotypes = await ops.algorithm.runGeneration(population, ops, ctx);
  }

  // Ensure last gen has replay if requested
  if (config.recordBestReplay) {
    const best = population.reduce((a, b) =>
      a.fitness.scalarFitness >= b.fitness.scalarFitness ? a : b,
    );
    if (!best.fitness.replay) {
      best.fitness = await evaluateGenotype(best.genotype, config.taskId, {
        recordReplay: true,
      });
    }
  }

  const best = population.reduce((a, b) =>
    a.fitness.scalarFitness >= b.fitness.scalarFitness ? a : b,
  );

  return { runId, history, finalPopulation: population, best };
}
