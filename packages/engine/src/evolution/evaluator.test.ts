import { describe, expect, it } from 'vitest';
import { createNodeEvaluator } from '../cli/nodeEvaluator.js';
import { createSeedDirectGraph } from '../encodings/directGraph.js';
import type { Genotype } from '../types.js';
import { createRng } from '../util/rng.js';
import {
  answerEvaluationRequest,
  inProcessEvaluator,
  WorkerPoolEvaluator,
  type EvaluationReply,
  type EvaluationRequest,
  type WorkerHandle,
} from './evaluator.js';
import { evaluatePopulation, runEvolution, type EvolutionResumeState, type RunConfig } from './runner.js';

const creatures = (n: number): Genotype[] =>
  Array.from({ length: n }, (_, i) => createSeedDirectGraph(createRng(i + 1)));

/** Worker stand-in whose behaviour per request is scripted by the test. */
function fakeWorker(handle: (request: EvaluationRequest) => Promise<EvaluationReply | 'crash'>) {
  const log = { terminated: 0 };
  const start = (): WorkerHandle => {
    let reply: (r: EvaluationReply) => void = () => {};
    let crash: () => void = () => {};
    return {
      post: (request) =>
        void handle(request).then((r) => (r === 'crash' ? crash() : reply(r))),
      onReply: (l) => (reply = l),
      onCrash: (l) => (crash = l),
      terminate: () => void (log.terminated += 1),
    };
  };
  return { start, log };
}

describe('WorkerPoolEvaluator', () => {
  it('keeps results in order when workers finish out of order', async () => {
    let delay = 40;
    const { start } = fakeWorker(async (request) => {
      await new Promise((r) => setTimeout(r, (delay -= 5)));
      return answerEvaluationRequest(request);
    });
    const genotypes = creatures(6);
    const scored = await evaluatePopulation(genotypes, 'walk', {
      evaluator: new WorkerPoolEvaluator(3, start),
    });
    expect(scored).toEqual(await evaluatePopulation(genotypes, 'walk'));
  });

  it('still scores every creature when all workers crash or none can start', async () => {
    const genotypes = creatures(5);
    const expected = await evaluatePopulation(genotypes, 'walk');
    const crashing = fakeWorker(async () => 'crash');
    const pools = [
      new WorkerPoolEvaluator(2, crashing.start),
      new WorkerPoolEvaluator(2, () => {
        throw new Error('no workers here');
      }),
    ];
    for (const evaluator of pools) {
      expect(await evaluatePopulation(genotypes, 'walk', { evaluator })).toEqual(expected);
    }
    expect(crashing.log.terminated).toBeGreaterThan(0);
  });

  it('reports simulation errors like in-process scoring does', async () => {
    const { start } = fakeWorker(answerEvaluationRequest);
    const [g] = creatures(1);
    await expect(new WorkerPoolEvaluator(1, start).evaluate(g!, 'fly')).rejects.toThrow('Unknown task');
    await expect(inProcessEvaluator.evaluate(g!, 'fly')).rejects.toThrow('Unknown task');
  });

  it('stops its workers and pending work on dispose', async () => {
    const { start, log } = fakeWorker(() => new Promise(() => {}));
    const pool = new WorkerPoolEvaluator(2, start);
    const pending = creatures(3).map((g) => pool.evaluate(g, 'walk'));
    const settled = Promise.allSettled(pending);
    pool.dispose();
    expect((await settled).every((r) => r.status === 'rejected')).toBe(true);
    expect(log.terminated).toBe(2);
    await expect(pool.evaluate(creatures(1)[0]!, 'walk')).rejects.toThrow('disposed');
  });
});

describe('evolution on real worker threads', () => {
  const config: RunConfig = {
    runId: 'pool',
    taskId: 'walk',
    encoding: 'direct-graph',
    populationSize: 8,
    generations: 3,
    seed: 5,
    mutation: 'random',
    crossover: 'subtree',
    selection: 'tournament',
    algorithm: 'generational',
  };

  it('matches a serial run exactly, including after a resume', async () => {
    const checkpoints: EvolutionResumeState[] = [];
    const serial = await runEvolution({
      ...config,
      onCheckpoint: (state) => void checkpoints.push(structuredClone(state)),
    });
    const evaluator = createNodeEvaluator(3);
    try {
      const parallel = await runEvolution({ ...config, evaluator });
      expect(parallel.history).toEqual(serial.history);
      const resumed = await runEvolution({ ...config, evaluator, resumeFrom: checkpoints[0] });
      expect(resumed.history).toEqual(serial.history);
    } finally {
      evaluator.dispose();
    }
  }, 30_000);
});
