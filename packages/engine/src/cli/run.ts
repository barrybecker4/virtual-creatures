#!/usr/bin/env node
import { availableParallelism } from 'node:os';
import { inProcessEvaluator } from '../evolution/evaluator.js';
import { DEFAULT_LEARNING_TRIES, DEFAULT_RHYTHM, runEvolution } from '../evolution/runner.js';
import type { LLMUsage } from '../llm/session.js';
import type { EncodingKind, RhythmKind } from '../types.js';
import { createNodeEvaluator } from './nodeEvaluator.js';

function arg(name: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0) return process.argv[idx + 1];
  return fallback;
}

async function main() {
  const generations = Number(arg('generations', '8'));
  const population = Number(arg('population', '12'));
  const workers = Number(arg('workers', String(availableParallelism() - 1)));
  const seed = Number(arg('seed', '42'));
  const learningTries = Number(arg('learning-tries', String(DEFAULT_LEARNING_TRIES)));
  const rhythm = arg('rhythm', DEFAULT_RHYTHM) as RhythmKind;
  if (!['separate', 'linked', 'sensing'].includes(rhythm)) {
    throw new Error(`--rhythm must be separate, linked or sensing, not ${rhythm}`);
  }
  const taskId = arg('task', 'walk')!;
  const encoding = arg('encoding', 'developmental') as EncodingKind;
  if (!['direct-graph', 'cppn', 'developmental'].includes(encoding)) {
    throw new Error(`--encoding must be direct-graph, cppn or developmental, not ${encoding}`);
  }
  const mutation = (arg('mutation', 'random') ?? 'random') as
    | 'random'
    | 'llm-guided'
    | 'scheduled';
  const crossover = arg('crossover', 'subtree') as 'subtree' | 'llm-guided';
  // A zoo chooses parents by kind of body, so asking for a selection method means one population
  const algorithm = arg('algorithm', process.argv.includes('--selection') ? 'generational' : 'map-elites') as
    | 'generational'
    | 'map-elites';
  if (!['generational', 'map-elites'].includes(algorithm)) {
    throw new Error(`--algorithm must be generational or map-elites, not ${algorithm}`);
  }
  const selection = (arg('selection', 'tournament') ?? 'tournament') as
    | 'tournament'
    | 'novelty';

  console.log(
    `Running evolution: task=${taskId} encoding=${encoding} pop=${population} gens=${generations} seed=${seed} mutation=${mutation} algorithm=${algorithm} selection=${selection} learning-tries=${learningTries} rhythm=${rhythm}`,
  );

  let llm: LLMUsage | undefined;
  const evaluator = workers > 1 ? createNodeEvaluator(workers) : inProcessEvaluator;
  const result = await runEvolution({
    taskId,
    encoding,
    populationSize: population,
    generations,
    seed,
    mutation,
    crossover,
    selection,
    algorithm,
    evaluator,
    learningTries,
    rhythm,
    llmBaseUrl: arg('llm-base-url'),
    onLlmUsage: (usage) => (llm = usage),
    recordBestReplay: false,
    onGeneration: ({ generation, best, population: pop }) => {
      const mean =
        pop.reduce((s, p) => s + p.fitness.scalarFitness, 0) / Math.max(1, pop.length);
      console.log(
        `gen ${generation.toString().padStart(3)}  best=${best.fitness.scalarFitness.toFixed(4)}  mean=${mean.toFixed(4)}  id=${best.genotype.id.slice(0, 8)}`,
      );
    },
  }).finally(() => evaluator.dispose());

  console.log('---');
  console.log(`runId=${result.runId}`);
  console.log(`bestFitness=${result.best.fitness.scalarFitness.toFixed(4)}`);
  console.log(`bestEncoding=${result.best.genotype.encoding}`);
  console.log(`raw=${JSON.stringify(result.best.fitness.raw)}`);
  if (llm) console.log(`llm=${JSON.stringify(llm)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
