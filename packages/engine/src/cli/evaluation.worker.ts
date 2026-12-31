import { parentPort } from 'node:worker_threads';
import { answerEvaluationRequest, type EvaluationRequest } from '../evolution/evaluator.js';

parentPort!.on('message', async (request: EvaluationRequest) => {
  parentPort!.postMessage(await answerEvaluationRequest(request));
});
