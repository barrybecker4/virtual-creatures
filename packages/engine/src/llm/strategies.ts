import type { LLMEditKind, LLMEdits } from '@vc/shared';
import type { CrossoverStrategy, EvolutionContext, Genotype, MutationStrategy } from '../types.js';
import { applyGeneCross, applyGeneEdit } from './geneEdit.js';
import { applyLLMEdit } from './genotypeEdit.js';
import type { EvolutionLLMClient, LLMReply } from './port.js';
import { buildCrossoverPrompt, buildGeneCrossPrompt, buildGenePrompt, buildMutationPrompt } from './prompts.js';
import type { LLMSession } from './session.js';

/** Asks the model for an edit; `fallback` stands in whenever that comes to nothing. */
export class LLMGuidedMutation implements MutationStrategy {
  readonly name = 'llm-guided';
  readonly waits = true;

  constructor(
    private readonly session: LLMSession,
    private readonly fallback: MutationStrategy,
  ) {}

  async mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    const { session } = this;
    let edited: Genotype | undefined;
    if (genotype.encoding === 'developmental') {
      edited = await session.edit('genes', buildGenePrompt(genotype, ctx, session.outcomes), (edit) =>
        applyGeneEdit(genotype, edit, ctx),
      );
    } else if (genotype.encoding === 'direct-graph') {
      edited = await session.edit('body', buildMutationPrompt(genotype, ctx, session.outcomes), (edit) =>
        applyLLMEdit(genotype, edit, ctx),
      );
    } else {
      throw new Error('LLM-guided mutation does not support CPPN bodies. Use random mutation with them.');
    }
    return edited ?? this.fallback.mutate(genotype, ctx);
  }
}

export class LLMGuidedCrossover implements CrossoverStrategy {
  readonly name = 'llm-guided';
  readonly waits = true;

  constructor(
    private readonly session: LLMSession,
    private readonly fallback: CrossoverStrategy,
  ) {}

  async crossover(a: Genotype, b: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    const { session } = this;
    let child: Genotype | undefined;
    if (a.encoding === 'cppn' || b.encoding === 'cppn') {
      throw new Error('LLM-guided crossover does not support CPPN bodies. Use subtree crossover with them.');
    }
    // A zoo may pick one creature as both parents, and there is then nothing to choose
    if (a.encoding === b.encoding && a.id !== b.id) {
      child =
        a.encoding === 'developmental'
          ? await session.edit('gene-cross', buildGeneCrossPrompt(a, b, ctx), (choice) =>
              applyGeneCross(a, b, choice, ctx),
            )
          : await session.edit('body', buildCrossoverPrompt(a, b, ctx), (edit) => applyLLMEdit(a, edit, ctx));
    }
    return child ? { ...child, parentIds: [a.id, b.id] } : this.fallback.crossover(a, b, ctx);
  }
}

/**
 * LLM macro probability — higher when fitness plateaus so morphology macros
 * can escape local optima; lower when fitness is still rising (micro fine-tune).
 * Swim gets a much higher plateau macro rate so structural exploration dominates.
 */
export function plateauMacroProbability(ctx: EvolutionContext, window = 5): number {
  const hist = ctx.populationHistory;
  const swim = ctx.taskId === 'swim';
  if (hist.length < window) return swim ? 0.4 : 0.28;
  const bests = hist.slice(-window).map((gen) => Math.max(...gen.map((g) => g.scalarFitness), 0));
  const slope = (bests[bests.length - 1]! - bests[0]!) / window;
  if (swim) {
    if (slope < 0.02) return 0.8;
    if (slope < 0.08) return 0.5;
    return 0.3;
  }
  if (slope < 0.02) return 0.45;
  if (slope < 0.08) return 0.28;
  return 0.18;
}

/** True when per-generation best has barely moved over the recent window. */
export function fitnessPlateaued(ctx: EvolutionContext, window = 3, minSlope = 0.02): boolean {
  const hist = ctx.populationHistory;
  if (hist.length < window) return false;
  const bests = hist.slice(-window).map((gen) => Math.max(...gen.map((g) => g.scalarFitness), 0));
  const slope = (bests[bests.length - 1]! - bests[0]!) / window;
  return slope < minSlope;
}

export class ScheduledMutation implements MutationStrategy {
  readonly name = 'scheduled';
  readonly waits: boolean;

  constructor(
    private macro: MutationStrategy,
    private micro: MutationStrategy,
    private macroProbability: (ctx: EvolutionContext) => number = plateauMacroProbability,
  ) {
    this.waits = !!macro.waits;
  }

  async mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    const useMacro = ctx.rng() < this.macroProbability(ctx);
    return (useMacro ? this.macro : this.micro).mutate(genotype, ctx);
  }
}

type Responder = <K extends LLMEditKind>(
  kind: K,
  prompt: string,
  signal?: AbortSignal,
) => LLMEdits[K] | LLMReply<K> | Promise<LLMEdits[K] | LLMReply<K>>;

/** In-memory adapter for tests and offline harnesses. Answers with an edit, or with a whole reply. */
export class MockEvolutionLLMClient implements EvolutionLLMClient {
  constructor(private readonly responder: Responder) {}

  async requestEdit<K extends LLMEditKind>(kind: K, prompt: string, signal?: AbortSignal): Promise<LLMReply<K>> {
    const answer = await this.responder(kind, prompt, signal);
    return 'calls' in answer ? answer : { calls: 1, edit: answer };
  }
}
