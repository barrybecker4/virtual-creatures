import type { LLMGenotypeEdit } from '@vc/shared';
import type { CrossoverStrategy, EvolutionContext, Genotype, MutationStrategy } from '../types.js';
import { applyLLMEdit } from './genotypeEdit.js';
import type { EvolutionLLMClient } from './port.js';
import { buildCrossoverPrompt, buildMutationPrompt } from './prompts.js';

export class LLMGuidedMutation implements MutationStrategy {
  readonly name = 'llm-guided';

  constructor(private client: EvolutionLLMClient) {}

  async mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    if (genotype.encoding !== 'direct-graph') {
      throw new Error(
        'LLM-guided mutation requires direct-graph encoding. Use random mutation with CPPN, or switch encoding to direct-graph.',
      );
    }
    const prompt = buildMutationPrompt(genotype, ctx);
    const edit = await this.client.requestGenotypeEdit(prompt);
    return applyLLMEdit(genotype, edit, ctx);
  }
}

export class LLMGuidedCrossover implements CrossoverStrategy {
  readonly name = 'llm-guided';

  constructor(private client: EvolutionLLMClient) {}

  async crossover(a: Genotype, b: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    if (a.encoding !== 'direct-graph' || b.encoding !== 'direct-graph') {
      throw new Error(
        'LLM-guided crossover requires direct-graph encoding. Use subtree crossover with CPPN, or switch encoding to direct-graph.',
      );
    }
    const prompt = buildCrossoverPrompt(a, b, ctx);
    const edit = await this.client.requestGenotypeEdit(prompt);
    const child = applyLLMEdit(a, edit, ctx);
    return { ...child, parentIds: [a.id, b.id] };
  }
}

/**
 * LLM macro probability — higher when fitness plateaus so morphology macros
 * can escape local optima; lower when fitness is still rising (micro fine-tune).
 */
export function plateauMacroProbability(ctx: EvolutionContext, window = 5): number {
  const hist = ctx.populationHistory;
  if (hist.length < window) return 0.28;
  const bests = hist.slice(-window).map((gen) => Math.max(...gen.map((g) => g.scalarFitness), 0));
  const slope = (bests[bests.length - 1]! - bests[0]!) / window;
  if (slope < 0.02) return 0.45;
  if (slope < 0.08) return 0.28;
  return 0.18;
}

export class ScheduledMutation implements MutationStrategy {
  readonly name = 'scheduled';

  constructor(
    private macro: MutationStrategy,
    private micro: MutationStrategy,
    private macroProbability: (ctx: EvolutionContext) => number = plateauMacroProbability,
  ) {}

  async mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    const useMacro = ctx.rng() < this.macroProbability(ctx);
    return useMacro ? this.macro.mutate(genotype, ctx) : this.micro.mutate(genotype, ctx);
  }
}

/** In-memory adapter for tests and offline harnesses. */
export class MockEvolutionLLMClient implements EvolutionLLMClient {
  constructor(private readonly responder: (prompt: string) => LLMGenotypeEdit | Promise<LLMGenotypeEdit>) {}

  async requestGenotypeEdit(prompt: string): Promise<LLMGenotypeEdit> {
    return this.responder(prompt);
  }
}
