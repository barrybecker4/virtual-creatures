import type { LLMEditKind, LLMEdits } from '@vc/shared';
import { llmCost } from '@vc/shared';
import type { ScoredGenotype } from '../types.js';
import type { EvolutionLLMClient } from './port.js';

/** What a run has asked of the model so far. */
export interface LLMUsage {
  /** Requests sent, retries included. */
  calls: number;
  /** Edits that were put to use. */
  edits: number;
  /** Times a random change had to stand in, because the call failed or its edit was no use. */
  fallbacks: number;
  inputTokens: number;
  outputTokens: number;
  /** Rough cost in US dollars; absent if the model's price is not known. */
  cost?: number;
  model?: string;
  /** Why the latest fallback was needed. */
  lastProblem?: string;
}

/** An earlier edit and how its creature then scored, shown to the model so it can learn from it. */
export interface EditOutcome {
  changes: string[];
  before: number;
  after: number;
}

export interface LLMSessionState {
  usage: LLMUsage;
  outcomes: EditOutcome[];
}

/** The model cannot be used, so the run stops rather than carry on at random under its name. */
export class LLMUnavailableError extends Error {
  override name = 'LLMUnavailableError';
}

const PARALLEL_CALLS = 6;
/** This many useless replies in a row means that something is wrong, not just unlucky. */
const FAILURES_IN_A_ROW = 8;
const OUTCOMES_KEPT = 8;

/** One run's dealings with the model: limits calls in flight, counts them, and remembers results. */
export class LLMSession {
  usage: LLMUsage = { calls: 0, edits: 0, fallbacks: 0, inputTokens: 0, outputTokens: 0 };
  /** Latest last. */
  outcomes: EditOutcome[] = [];
  private failedInARow = 0;
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly controller = new AbortController();
  private stopped?: LLMUnavailableError;

  constructor(
    private readonly client: EvolutionLLMClient,
    private readonly onUsage?: (usage: LLMUsage) => void,
    state?: LLMSessionState,
  ) {
    if (state) {
      this.usage = { ...state.usage };
      this.outcomes = [...state.outcomes];
    }
  }

  state(): LLMSessionState {
    return { usage: { ...this.usage }, outcomes: [...this.outcomes] };
  }

  /** Drop calls in flight and refuse further ones. */
  cancel(): void {
    this.stopped ??= new LLMUnavailableError('Cancelled');
    this.controller.abort();
  }

  /**
   * Ask for an edit and put it to use; `apply` throws if the edit is no use. Undefined means
   * the caller should make a random change instead.
   */
  async edit<K extends LLMEditKind, T>(
    kind: K,
    prompt: string,
    apply: (edit: LLMEdits[K]) => T,
  ): Promise<T | undefined> {
    await this.takeTurn();
    try {
      if (this.stopped) throw this.stopped;
      const reply = await this.client.requestEdit(kind, prompt, this.controller.signal);
      if (this.stopped) throw this.stopped;
      this.count(reply);
      if ('error' in reply) return this.failed(reply.error, reply.hopeless);
      let result: T;
      try {
        result = apply(reply.edit);
      } catch (err) {
        return this.failed(err instanceof Error ? err.message : String(err));
      }
      this.failedInARow = 0;
      this.usage.edits += 1;
      return result;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
      this.onUsage?.({ ...this.usage });
    }
  }

  /** Note how the creatures made by the latest edits turned out. */
  learnFrom(population: ScoredGenotype[]): void {
    for (const { genotype, fitness } of population) {
      const { llmChanges, parentFitness } = genotype.metadata ?? {};
      if (!Array.isArray(llmChanges) || typeof parentFitness !== 'number') continue;
      this.outcomes.push({ changes: llmChanges as string[], before: parentFitness, after: fitness.scalarFitness });
    }
    this.outcomes = this.outcomes.slice(-OUTCOMES_KEPT);
  }

  private async takeTurn(): Promise<void> {
    if (this.active < PARALLEL_CALLS) this.active += 1;
    // Whoever finishes hands its place straight on
    else await new Promise<void>((go) => this.waiting.push(go));
  }

  private count({ calls, tokens, model }: { calls: number; tokens?: { input: number; output: number }; model?: string }) {
    const { usage } = this;
    usage.calls += calls;
    usage.inputTokens += tokens?.input ?? 0;
    usage.outputTokens += tokens?.output ?? 0;
    usage.model = model ?? usage.model;
    usage.cost = llmCost(usage.model, { input: usage.inputTokens, output: usage.outputTokens });
  }

  private failed(problem: string, hopeless = false): undefined {
    this.failedInARow += 1;
    if (hopeless || this.failedInARow >= FAILURES_IN_A_ROW) {
      const what = hopeless ? 'the model cannot be used' : `${this.failedInARow} LLM edits in a row failed`;
      this.stopped = new LLMUnavailableError(`Stopped because ${what}. ${problem}`);
      this.controller.abort();
      throw this.stopped;
    }
    this.usage.fallbacks += 1;
    this.usage.lastProblem = problem;
    return undefined;
  }
}
