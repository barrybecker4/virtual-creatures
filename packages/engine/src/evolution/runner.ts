import { createSeedCppn } from '../encodings/cppn.js';
import { withoutPushOff } from '../encodings/developmental/genome.js';
import { createSeedDevelopmental } from '../encodings/developmental/seeds.js';
import { createSeedDirectGraph } from '../encodings/directGraph.js';
import { SimpleGenerationalGA } from './algorithms.js';
import { MapElitesAlgorithm, type ArchiveSnapshot } from './mapElites.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { NoveltySearchSelection, TournamentSelection } from '../operators/selection.js';
import { SubtreeCrossover } from '../operators/subtreeCrossover.js';
import { inProcessEvaluator, type Evaluator } from './evaluator.js';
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
  RhythmKind,
  ScoredGenotype,
  SelectionStrategy,
} from '../types.js';
import { createRng, uuid } from '../util/rng.js';
import {
  HttpEvolutionLLMClient,
  LLMGuidedCrossover,
  LLMGuidedMutation,
  LLMSession,
  ScheduledMutation,
  type EvolutionLLMClient,
  type LLMSessionState,
  type LLMUsage,
} from '../llm/llmGuided.js';

/** Engine state needed to continue a run after sleep / page reload. */
export interface EvolutionResumeState {
  runId: string;
  /** Next generation index to evaluate (0-based). */
  nextGeneration: number;
  /** Unevaluated genotypes for `nextGeneration` (after breeding). */
  genotypes: Genotype[];
  populationHistory: FitnessResult[][];
  archive?: ArchiveSnapshot;
  /** Present on runs that use an LLM. */
  llm?: LLMSessionState;
  rngState: number;
  /**
   * Interactive pause: last scored population awaiting ratings.
   * When set, `genotypes` may be empty until after breed.
   */
  awaitingHuman?: {
    completedGeneration: number;
    population: ScoredGenotype[];
  };
}

/** Practice runs per new creature that the app and CLI start with. */
export const DEFAULT_LEARNING_TRIES = 8;
/**
 * Rhythm for new creatures that the app and CLI start with. At equal simulation counts it beat
 * separate clocks in swim, jump and reach and was level in walk; senses did not add to it.
 */
export const DEFAULT_RHYTHM: RhythmKind = 'linked';

// Best of the settings compared at equal simulation counts over all five tasks
/** Share of the population that lives on each generation while learning is on. */
const SURVIVOR_FRACTION = 0.25;
/** Extra practice for creatures that live on. */
const SURVIVOR_TRIES = 4;

function practiceTries(config: RunConfig): number {
  return config.encoding === 'cppn' ? 0 : Math.max(0, config.learningTries ?? 0);
}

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
  /** Used in place of the worker at `llmBaseUrl`, e.g. by tests. */
  llmClient?: EvolutionLLMClient;
  /** Called after every LLM call with the run's totals. */
  onLlmUsage?: (usage: LLMUsage) => void;
  recordBestReplay?: boolean;
  onGeneration?: (info: {
    generation: number;
    population: ScoredGenotype[];
    best: ScoredGenotype;
    archive?: ArchiveSnapshot;
  }) => void | Promise<void>;
  /** Called as each creature of a generation finishes, since practice makes generations long. */
  onProgress?: (info: { generation: number; done: number; total: number }) => void;
  /** Interactive mode: called after each generation except the last. */
  onAwaitHuman?: (info: {
    generation: number;
    population: ScoredGenotype[];
  }) => Promise<{ ratings: Record<string, number>; blend: number } | 'stop'>;
  /**
   * Called after breeding produces the next genotypes (or when pausing for human).
   * Persist this to resume after sleep / tab discard.
   */
  onCheckpoint?: (state: EvolutionResumeState) => void | Promise<void>;
  /** Scores creatures; the caller disposes it. Default: one at a time on this thread. */
  evaluator?: Evaluator;
  /**
   * Practice runs each new creature gets to tune its movement before it is judged (default 0).
   * Each try costs one more simulation; bodies that stay far behind their parent stop early.
   * Also turns on survival by body age, so new bodies are not crowded out by practised ones.
   * Has no effect on CPPN bodies.
   */
  learningTries?: number;
  /**
   * How new creatures time their joints (default 'separate'): each joint on its own clock, one
   * shared beat with evolved delays, or the shared beat plus touch and tilt. Has no effect on
   * CPPN bodies.
   */
  rhythm?: RhythmKind;
  /** Fraction of gen-0 drawn from `seedElites` (0–1). Default 0. */
  eliteFraction?: number;
  /** Prior elites to mix into the starting population. */
  seedElites?: Genotype[];
  /** Continue from a prior checkpoint instead of seeding gen 0. */
  resumeFrom?: EvolutionResumeState;
}

export function resolveStrategies(config: RunConfig): {
  mutation: MutationStrategy;
  crossover: CrossoverStrategy;
  selection: SelectionStrategy;
  algorithm: EvolutionAlgorithm;
  /** The run's dealings with an LLM, if it uses one. */
  llm?: LLMSession;
} {
  const random = new RandomMutation();
  const subtree = new SubtreeCrossover();
  let mutation: MutationStrategy = random;
  let crossover: CrossoverStrategy = subtree;

  let llm: LLMSession | undefined;
  if (config.mutation !== 'random' || config.crossover === 'llm-guided') {
    const client = config.llmClient ?? new HttpEvolutionLLMClient(config.llmBaseUrl ?? 'http://127.0.0.1:8791');
    llm = new LLMSession(client, config.onLlmUsage, config.resumeFrom?.llm);
    const guided = new LLMGuidedMutation(llm, random);
    if (config.mutation === 'llm-guided') mutation = guided;
    if (config.mutation === 'scheduled') mutation = new ScheduledMutation(guided, random);
    if (config.crossover === 'llm-guided') crossover = new LLMGuidedCrossover(llm, subtree);
  }

  const selection: SelectionStrategy =
    config.selection === 'novelty' ? new NoveltySearchSelection() : new TournamentSelection(3);

  const algorithm: EvolutionAlgorithm =
    config.algorithm === 'map-elites'
      ? new MapElitesAlgorithm(practiceTries(config) > 0)
      : new SimpleGenerationalGA(0.6, 2, 0.15, practiceTries(config) > 0 ? SURVIVOR_FRACTION : 0);

  return { mutation, crossover, selection, algorithm, llm };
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

/** Add a full-length replay, keeping the score the creature was selected on. */
async function withReplay(scored: ScoredGenotype, taskId: string): Promise<FitnessResult> {
  const { replay } = await evaluateGenotype(scored.genotype, taskId, { recordReplay: true });
  return { ...scored.fitness, replay };
}

export async function evaluatePopulation(
  genotypes: Genotype[],
  taskId: string,
  opts?: {
    evaluator?: Evaluator;
    recordBestReplay?: boolean;
    learningTries?: number;
    survivorTries?: number;
    onScored?: (done: number) => void;
  },
): Promise<ScoredGenotype[]> {
  const evaluator = opts?.evaluator ?? inProcessEvaluator;
  let done = 0;
  const scored = await mapPool(genotypes, evaluator.concurrency, async (g) => {
    const tries = (g.metadata?.elitePreserved ? opts?.survivorTries : opts?.learningTries) ?? 0;
    const result = await evaluator.evaluate(g, taskId, tries);
    opts?.onScored?.(++done);
    return result;
  });

  if (opts?.recordBestReplay && scored.length) {
    const best = scored.reduce((a, b) =>
      a.fitness.scalarFitness >= b.fitness.scalarFitness ? a : b,
    );
    best.fitness = await withReplay(best, taskId);
  }

  return scored;
}

/** Starts used to confirm a score, in metres above the usual one. */
const RETEST_LIFTS = [0.004, 0.008] as const;
/** A retest this close to the first score settles it. */
const RETEST_AGREES = 0.1;

/**
 * Test contenders again from a slightly different start, and once more if the two scores
 * disagree. Each is then judged by the lower of two scores or the middle one of three.
 */
async function confirmScores(contenders: ScoredGenotype[], taskId: string, evaluator: Evaluator): Promise<void> {
  const from = async (c: ScoredGenotype, lift: number) =>
    (await evaluator.retest(c.genotype, taskId, lift)).fitness.scalarFitness;
  await mapPool(contenders, evaluator.concurrency, async (c) => {
    const firstScore = c.fitness.scalarFitness;
    const scores = [firstScore, await from(c, RETEST_LIFTS[0])];
    const agree = Math.abs(scores[1]! - firstScore) <= RETEST_AGREES * firstScore;
    if (!agree) scores.push(await from(c, RETEST_LIFTS[1]));
    scores.sort((a, b) => a - b);
    const settled = agree ? scores[0]! : scores[1]!;
    c.fitness = { ...c.fitness, scalarFitness: settled, raw: { ...c.fitness.raw, firstScore } };
  });
}

function cloneEliteSeed(elite: Genotype, rng: () => number): Genotype {
  const clone = structuredClone(elite);
  const originalId = elite.id;
  // Scores the elite earned earlier may come from different physics: make it prove itself again
  const {
    parentFitness: _p,
    lineageBest: _b,
    lineagePeakFitness: _k,
    scoreToBeat: _s,
    elitePreserved: _e,
    learning: _l,
    bodyAge: _a,
    ...meta
  } = clone.metadata ?? {};
  return {
    ...clone,
    id: uuid(rng),
    generation: 0,
    parentIds: [originalId],
    metadata: { ...meta, seededFromElite: true },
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
  opts?: { eliteFraction?: number; seedElites?: Genotype[]; rhythm?: RhythmKind },
): Genotype[] {
  const variant = taskId === 'swim' ? 'swimmer' : 'walker';
  const fraction = Math.max(0, Math.min(1, opts?.eliteFraction ?? 0));
  const elites = opts?.seedElites ?? [];
  const eliteCount =
    elites.length === 0 || fraction <= 0 ? 0 : Math.min(n, Math.round(n * fraction));

  const out: Genotype[] = [];
  for (const elite of pickEliteSlots(elites, eliteCount, rng)) {
    out.push(cloneEliteSeed(getTask(taskId).allowsPushOff ? elite : withoutPushOff(elite), rng));
  }
  while (out.length < n) {
    if (encoding === 'cppn') out.push(createSeedCppn(rng, 0));
    else if (encoding === 'developmental') out.push(createSeedDevelopmental(rng, 0, taskId, opts?.rhythm));
    else out.push(createSeedDirectGraph(rng, 0, variant, opts?.rhythm));
  }
  return out;
}

function stripReplay(fitness: FitnessResult): FitnessResult {
  return { ...fitness, replay: undefined };
}

function slimPopulation(population: ScoredGenotype[]): ScoredGenotype[] {
  return population.map((p) => ({
    ...p,
    fitness: stripReplay(p.fitness),
  }));
}

function rngStateOf(rng: ReturnType<typeof createRng>): number {
  return rng.getState();
}

export async function runEvolution(config: RunConfig): Promise<{
  runId: string;
  history: FitnessResult[][];
  finalPopulation: ScoredGenotype[];
  best: ScoredGenotype;
}> {
  const resume = config.resumeFrom;
  const rng = createRng(resume?.rngState ?? config.seed ?? 42);
  const runId = resume?.runId ?? config.runId ?? uuid(rng);
  const task = getTask(config.taskId);
  const ops = resolveStrategies(config);
  const zoo = ops.algorithm instanceof MapElitesAlgorithm ? ops.algorithm : undefined;
  /** A zoo breeds from its winners without putting them through each generation again. */
  const fittest = (population: ScoredGenotype[]) =>
    zoo?.winners()[0] ??
    population.reduce((a, b) => (a.fitness.scalarFitness >= b.fitness.scalarFitness ? a : b));

  if (resume?.archive) zoo?.loadSnapshot(resume.archive);

  let genotypes: Genotype[] = resume
    ? [...(resume.genotypes ?? [])]
    : seedPopulation(config.encoding, config.populationSize, rng, config.taskId, {
        eliteFraction: config.eliteFraction,
        seedElites: config.seedElites,
        rhythm: config.rhythm,
      });
  const history: FitnessResult[][] = resume?.populationHistory
    ? resume.populationHistory.map((gen) => gen.map(stripReplay))
    : [];
  let population: ScoredGenotype[] = [];
  let startGen = resume?.nextGeneration ?? 0;

  const emitCheckpoint = async (state: EvolutionResumeState) => {
    await config.onCheckpoint?.(state);
  };

  // Interactive resume: wait for ratings, then breed before evaluating next gen
  if (resume?.awaitingHuman) {
    population = slimPopulation(resume.awaitingHuman.population);
    const completedGen = resume.awaitingHuman.completedGeneration;
    const decision = await config.onAwaitHuman?.({
      generation: completedGen,
      population,
    });
    if (!decision || decision === 'stop') {
      const best = fittest(population);
      return { runId, history, finalPopulation: population, best };
    }
    population = applyHumanRatings(population, decision.ratings, decision.blend);
    const ctx: EvolutionContext = {
      runId,
      generation: completedGen,
      populationHistory: history,
      taskDescription: task.description,
      taskId: config.taskId,
      rhythm: config.rhythm,
      encoding: config.encoding,
      rng,
    };
    ops.llm?.learnFrom(population);
    genotypes = await ops.algorithm.runGeneration(population, ops, ctx);
    startGen = completedGen + 1;
    await emitCheckpoint({
      runId,
      nextGeneration: startGen,
      genotypes,
      populationHistory: history,
      archive: zoo?.snapshot(),
      llm: ops.llm?.state(),
      rngState: rngStateOf(rng),
    });
  }

  for (let gen = startGen; gen < config.generations; gen++) {
    population = await evaluatePopulation(genotypes, config.taskId, {
      evaluator: config.evaluator,
      learningTries: practiceTries(config),
      survivorTries: Math.min(SURVIVOR_TRIES, practiceTries(config)),
      onScored: (done) =>
        config.onProgress?.({ generation: gen, done, total: genotypes.length }),
    });
    if (zoo) {
      await confirmScores(zoo.contenders(population), config.taskId, config.evaluator ?? inProcessEvaluator);
    }
    // Refresh lineageBest / lineagePeakFitness after scoring so LLM prompts stay current
    for (const p of population) {
      const fit = p.fitness.scalarFitness;
      const prev =
        typeof p.genotype.metadata?.lineageBest === 'number' ? p.genotype.metadata.lineageBest : 0;
      const peak = Math.max(fit, prev);
      p.genotype.metadata = {
        ...p.genotype.metadata,
        lineageBest: peak,
        lineagePeakFitness: peak,
      };
    }
    history.push(population.map((p) => stripReplay(p.fitness)));

    zoo?.ingest(population, gen);
    const archive = zoo?.snapshot();
    const best = fittest(population);
    const show = !!config.recordBestReplay && (config.interactive || gen === config.generations - 1);
    if (show && !best.fitness.replay) best.fitness = await withReplay(best, config.taskId);

    await config.onGeneration?.({ generation: gen, population, best, archive });

    if (gen === config.generations - 1) break;

    if (config.interactive) {
      await emitCheckpoint({
        runId,
        nextGeneration: gen + 1,
        genotypes: [],
        populationHistory: history,
        archive,
        llm: ops.llm?.state(),
        rngState: rngStateOf(rng),
        awaitingHuman: {
          completedGeneration: gen,
          population: slimPopulation(population),
        },
      });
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
      rhythm: config.rhythm,
      encoding: config.encoding,
      rng,
    };
    ops.llm?.learnFrom(population);
    genotypes = await ops.algorithm.runGeneration(population, ops, ctx);

    await emitCheckpoint({
      runId,
      nextGeneration: gen + 1,
      genotypes,
      populationHistory: history,
      archive,
      llm: ops.llm?.state(),
      rngState: rngStateOf(rng),
    });
  }

  // Ensure last gen has replay if requested
  if (config.recordBestReplay && population.length) {
    const best = fittest(population);
    if (!best.fitness.replay) {
      best.fitness = await withReplay(best, config.taskId);
    }
  }

  const best = fittest(population);

  return { runId, history, finalPopulation: population, best };
}
