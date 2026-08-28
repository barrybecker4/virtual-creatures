import type { LLMGenotypeEdit } from '@vc/shared';

/** Port: request a validated genotype edit from an LLM backend. */
export interface EvolutionLLMClient {
  requestGenotypeEdit(prompt: string): Promise<LLMGenotypeEdit>;
}
