/// <reference lib="webworker" />
import { evaluateGenotype, type Genotype, type SimulationFrame } from '@vc/engine';

export type PlaybackIn = {
  type: 'simulate';
  requestId: number;
  taskId: string;
  genotype: Genotype;
};

export type PlaybackOut =
  | {
      type: 'replay';
      requestId: number;
      genotypeId: string;
      frames: SimulationFrame[];
    }
  | { type: 'error'; requestId: number; message: string };

self.onmessage = async (ev: MessageEvent<PlaybackIn>) => {
  const msg = ev.data;
  if (msg.type !== 'simulate') return;
  try {
    const result = await evaluateGenotype(msg.genotype, msg.taskId, {
      recordReplay: true,
      maxSteps: 600,
    });
    const out: PlaybackOut = {
      type: 'replay',
      requestId: msg.requestId,
      genotypeId: msg.genotype.id,
      frames: result.replay ?? [],
    };
    self.postMessage(out);
  } catch (err) {
    const out: PlaybackOut = {
      type: 'error',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(out);
  }
};
