/// <reference lib="webworker" />
import { answerEvaluationRequest, type EvaluationRequest } from '@vc/engine';

self.onmessage = async (ev: MessageEvent<EvaluationRequest>) => {
  self.postMessage(await answerEvaluationRequest(ev.data));
};
