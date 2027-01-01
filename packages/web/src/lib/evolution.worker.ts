/// <reference lib="webworker" />
import {
  runEvolution,
  type ArchiveSnapshot,
  type EvolutionResumeState,
  type LLMUsage,
  type RunConfig,
  type ScoredGenotype,
} from '@vc/engine';
import { createBrowserEvaluator } from './browserEvaluator';

export type WorkerIn =
  | {
      type: 'start';
      config: Omit<RunConfig, 'onGeneration' | 'onAwaitHuman' | 'onCheckpoint' | 'onProgress' | 'onLlmUsage' | 'llmClient' | 'evaluator'>;
    }
  | {
      type: 'resume';
      config: Omit<
        RunConfig,
        'onGeneration' | 'onAwaitHuman' | 'onCheckpoint' | 'onProgress' | 'onLlmUsage' | 'llmClient' | 'evaluator' | 'resumeFrom'
      >;
      resumeFrom: EvolutionResumeState;
    }
  | { type: 'advance'; ratings: Record<string, number>; blend: number }
  | { type: 'stop' };

export type WorkerOut =
  | {
      type: 'generation';
      generation: number;
      bestFitness: number;
      meanFitness: number;
      /** Best fitness among non-elite-preserved individuals (visible progress under elitism). */
      bestOffspringFitness: number;
      population: ScoredGenotype[];
      /** Not in `population` if it is a zoo winner from an earlier generation. */
      best: ScoredGenotype;
      reasoning: Array<{ genotypeId: string; reasoning: string }>;
      archive?: ArchiveSnapshot;
      awaitingHuman?: boolean;
    }
  | {
      type: 'checkpoint';
      state: EvolutionResumeState;
    }
  | { type: 'llm'; usage: LLMUsage }
  | { type: 'await-ratings'; generation: number }
  | { type: 'progress'; generation: number; done: number; total: number }
  | { type: 'done'; best: ScoredGenotype; population: ScoredGenotype[] }
  | { type: 'error'; message: string }
  | { type: 'status'; message: string };

let abort = false;
let activeRun = 0;
let advanceWaiter: ((value: { ratings: Record<string, number>; blend: number } | 'stop') => void) | null =
  null;

self.onmessage = async (ev: MessageEvent<WorkerIn>) => {
  const msg = ev.data;
  if (msg.type === 'stop') {
    abort = true;
    advanceWaiter?.('stop');
    advanceWaiter = null;
    return;
  }
  if (msg.type === 'advance') {
    advanceWaiter?.({ ratings: msg.ratings, blend: msg.blend });
    advanceWaiter = null;
    return;
  }
  if (msg.type !== 'start' && msg.type !== 'resume') return;

  abort = false;
  const run = ++activeRun;
  const post = (data: WorkerOut) => {
    if (run !== activeRun) return;
    self.postMessage(data);
  };

  const resumeFrom = msg.type === 'resume' ? msg.resumeFrom : msg.config.resumeFrom;

  // Stop terminates this worker, and its own workers with it; `finally` covers normal ends
  const evaluator = createBrowserEvaluator();
  try {
    post({
      type: 'status',
      message: resumeFrom ? 'Resuming from checkpoint…' : 'Initializing physics…',
    });
    const result = await runEvolution({
      ...msg.config,
      resumeFrom,
      evaluator,
      recordBestReplay: true,
      onLlmUsage: (usage) => post({ type: 'llm', usage }),
      onProgress: (progress) => post({ type: 'progress', ...progress }),
      onCheckpoint: async (state) => {
        if (abort || run !== activeRun) return;
        post({ type: 'checkpoint', state });
      },
      onGeneration: async ({ generation, population, best, archive }) => {
        if (abort || run !== activeRun) throw new Error('Aborted');
        const mean =
          population.reduce((s, p) => s + p.fitness.scalarFitness, 0) / population.length;
        const reasoning = population
          .map((p) => {
            if (p.genotype.metadata?.mutationOp !== 'llm-guided') return null;
            const r = p.genotype.metadata?.llmReasoning;
            return typeof r === 'string'
              ? { genotypeId: p.genotype.id, reasoning: r }
              : null;
          })
          .filter(Boolean) as Array<{ genotypeId: string; reasoning: string }>;

        const slim = population.map((p) => ({
          ...p,
          fitness: {
            ...p.fitness,
            replay: p.genotype.id === best.genotype.id ? p.fitness.replay : undefined,
          },
        }));

        const last = generation >= (msg.config.generations ?? 1) - 1;
        const offspring = population.filter((p) => !p.genotype.metadata?.elitePreserved);
        const bestOffspringFitness =
          offspring.length > 0
            ? Math.max(...offspring.map((p) => p.fitness.scalarFitness))
            : best.fitness.scalarFitness;
        post({
          type: 'generation',
          generation,
          bestFitness: best.fitness.scalarFitness,
          meanFitness: mean,
          bestOffspringFitness,
          population: slim,
          best,
          reasoning,
          archive,
          awaitingHuman: !!msg.config.interactive && !last,
        });
      },
      onAwaitHuman: async ({ generation }) => {
        if (abort || run !== activeRun) return 'stop';
        post({ type: 'await-ratings', generation });
        return new Promise((resolve) => {
          advanceWaiter = resolve;
        });
      },
    });

    if (run !== activeRun) return;
    post({ type: 'done', best: result.best, population: result.finalPopulation });
  } catch (err) {
    if (run !== activeRun) return;
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    evaluator.dispose();
  }
};
