import { evaluateGenotype } from '../simulation/simulate.js';
import { getTask } from '../simulation/tasks.js';
import type { Genotype, ScoredGenotype } from '../types.js';
import { learnController } from './learning.js';

/** Scores creatures. Swappable so a run can use worker threads where the host has them. */
export interface Evaluator {
  /** How many creatures it can usefully score at once. */
  readonly concurrency: number;
  /**
   * Score a creature, first letting it practise for `tries` runs (default 0). Returns the
   * creature as practised: same id and body, with whatever controller it learned.
   */
  evaluate(genotype: Genotype, taskId: string, tries?: number): Promise<ScoredGenotype>;
  /**
   * Score it once more as it is, from a start that is higher by `startLift` metres, and in
   * finer time steps if the task asks for that.
   */
  retest(genotype: Genotype, taskId: string, startLift: number): Promise<ScoredGenotype>;
  /** Release any workers. The evaluator must not be used afterwards. */
  dispose(): void;
}

/** Scores creatures one at a time on the calling thread. */
export const inProcessEvaluator: Evaluator = {
  concurrency: 1,
  evaluate: (genotype, taskId, tries = 0) =>
    learnController(genotype, tries, (g) => evaluateGenotype(g, taskId, { recordReplay: false })),
  retest: async (genotype, taskId, startLift) => ({
    genotype,
    fitness: await evaluateGenotype(genotype, taskId, {
      recordReplay: false,
      startLift,
      ...(getTask(taskId).retestFinely ? { dt: 1 / 240 } : {}),
    }),
  }),
  dispose: () => {},
};

export interface EvaluationRequest {
  genotype: Genotype;
  taskId: string;
  tries?: number;
  /** Set to retest instead. */
  startLift?: number;
}

export type EvaluationReply = { result: ScoredGenotype } | { error: string };

function answer({ genotype, taskId, tries, startLift }: EvaluationRequest): Promise<ScoredGenotype> {
  return startLift === undefined
    ? inProcessEvaluator.evaluate(genotype, taskId, tries)
    : inProcessEvaluator.retest(genotype, taskId, startLift);
}

/** Worker side of the pool: score one request. Never throws. */
export async function answerEvaluationRequest(request: EvaluationRequest): Promise<EvaluationReply> {
  try {
    return { result: await answer(request) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** The little a pool needs from a browser Worker or a Node worker thread. */
export interface WorkerHandle {
  post(request: EvaluationRequest): void;
  onReply(listener: (reply: EvaluationReply) => void): void;
  /** The worker failed to load or crashed; it will not reply again. */
  onCrash(listener: () => void): void;
  terminate(): void;
}

interface Job extends EvaluationRequest {
  resolve(result: ScoredGenotype): void;
  reject(err: Error): void;
}

/**
 * Scores creatures on a pool of workers, one creature per worker at a time.
 *
 * Every simulation is independent and deterministic, so results do not depend on which
 * worker ran a creature or in what order. Workers start on demand. If one crashes, its
 * creature is scored on the calling thread; after repeated crashes the pool stops starting
 * new ones, so a host that cannot run workers still finishes, only slower.
 */
export class WorkerPoolEvaluator implements Evaluator {
  readonly concurrency: number;
  private readonly idle: WorkerHandle[] = [];
  private readonly busy = new Map<WorkerHandle, Job>();
  private readonly queue: Job[] = [];
  private crashes = 0;
  private disposed = false;

  constructor(
    size: number,
    private readonly startWorker: () => WorkerHandle,
  ) {
    this.concurrency = Math.max(1, Math.floor(size) || 1);
  }

  evaluate(genotype: Genotype, taskId: string, tries = 0): Promise<ScoredGenotype> {
    return this.submit({ genotype, taskId, tries });
  }

  retest(genotype: Genotype, taskId: string, startLift: number): Promise<ScoredGenotype> {
    return this.submit({ genotype, taskId, startLift });
  }

  private submit(request: EvaluationRequest): Promise<ScoredGenotype> {
    if (this.disposed) return Promise.reject(new Error('Evaluator disposed'));
    return new Promise((resolve, reject) => {
      this.queue.push({ ...request, resolve, reject });
      this.dispatch();
    });
  }

  dispose(): void {
    this.disposed = true;
    const abandoned = [...this.busy.values(), ...this.queue.splice(0)];
    for (const worker of [...this.idle.splice(0), ...this.busy.keys()]) worker.terminate();
    this.busy.clear();
    for (const job of abandoned) job.reject(new Error('Evaluator disposed'));
  }

  private dispatch(): void {
    while (this.queue.length > 0) {
      const worker = this.idle.pop() ?? this.tryStart();
      if (!worker) {
        // All workers are busy, and the next reply dispatches again; with none at all, do it here
        if (this.busy.size === 0) for (const job of this.queue.splice(0)) this.runHere(job);
        return;
      }
      const job = this.queue.shift()!;
      this.busy.set(worker, job);
      const { resolve: _r, reject: _j, ...request } = job;
      worker.post(request);
    }
  }

  private tryStart(): WorkerHandle | undefined {
    if (this.busy.size >= this.concurrency || this.crashes >= this.concurrency) return undefined;
    let worker: WorkerHandle;
    try {
      worker = this.startWorker();
    } catch {
      this.crashes = this.concurrency;
      return undefined;
    }
    worker.onReply((reply) => {
      const job = this.busy.get(worker);
      if (!job) return;
      this.busy.delete(worker);
      this.idle.push(worker);
      if ('result' in reply) job.resolve(reply.result);
      else job.reject(new Error(reply.error));
      this.dispatch();
    });
    worker.onCrash(() => {
      const job = this.busy.get(worker);
      this.busy.delete(worker);
      const at = this.idle.indexOf(worker);
      if (at >= 0) this.idle.splice(at, 1);
      worker.terminate();
      if (this.disposed) return;
      this.crashes += 1;
      if (job) this.runHere(job);
      this.dispatch();
    });
    return worker;
  }

  private runHere(job: Job): void {
    answer(job).then(job.resolve, job.reject);
  }
}
