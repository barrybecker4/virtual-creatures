import { inProcessEvaluator, WorkerPoolEvaluator, type Evaluator } from '@vc/engine';

/** Scores creatures on web workers, leaving one core for the page. */
export function createBrowserEvaluator(): Evaluator {
  if (typeof Worker === 'undefined') return inProcessEvaluator;
  return new WorkerPoolEvaluator((navigator.hardwareConcurrency || 2) - 1, () => {
    const worker = new Worker(new URL('./evaluation.worker.ts', import.meta.url), {
      type: 'module',
    });
    return {
      post: (request) => worker.postMessage(request),
      onReply: (listener) => worker.addEventListener('message', (ev) => listener(ev.data)),
      onCrash: (listener) => worker.addEventListener('error', listener),
      terminate: () => worker.terminate(),
    };
  });
}
