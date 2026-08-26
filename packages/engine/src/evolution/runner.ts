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
    const client = new HttpEvolutionLLMClient(config.llmBaseUrl ?? 'http://127.0.0.1:8787');
    const llmMut = new LLMGuidedMutation(client, random);
    mutation =
      config.mutation === 'scheduled' ? new ScheduledMutation(llmMut, random) : llmMut;
  }

  if (config.crossover === 'llm-guided') {
    const client = new HttpEvolutionLLMClient(config.llmBaseUrl ?? 'http://127.0.0.1:8787');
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

export function seedPopulation(
  encoding: EncodingKind,
  n: number,
  rng: () => number,
  taskId = 'walk',
): Genotype[] {
  const variant = taskId === 'swim' ? 'swimmer' : 'walker';
  const out: Genotype[] = [];
  for (let i = 0; i < n; i++) {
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

  let genotypes = seedPopulation(config.encoding, config.populationSize, rng, config.taskId);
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
