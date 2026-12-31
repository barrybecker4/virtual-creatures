import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { WorkerPoolEvaluator, type Evaluator } from '../evolution/evaluator.js';

/** Scores creatures on worker threads, leaving one core free by default. */
export function createNodeEvaluator(size = availableParallelism() - 1): Evaluator {
  return new WorkerPoolEvaluator(size, () => {
    // Run through tsx: worker threads do not inherit the parent's TypeScript loader
    const worker = new Worker(new URL('./evaluation.worker.ts', import.meta.url), {
      execArgv: ['--import', 'tsx'],
    });
    return {
      post: (request) => worker.postMessage(request),
      onReply: (listener) => worker.on('message', listener),
      onCrash: (listener) => worker.on('error', listener),
      terminate: () => void worker.terminate(),
    };
  });
}
