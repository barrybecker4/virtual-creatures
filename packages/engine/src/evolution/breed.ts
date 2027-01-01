import type { CrossoverStrategy, EvolutionContext, Genotype, MutationStrategy } from '../types.js';
import { createRng } from '../util/rng.js';

/**
 * Breed `count` children, in order. Ones that wait for an LLM are bred side by side, each with
 * random numbers of its own, so the result does not depend on which reply arrives first.
 */
export async function breed(
  count: number,
  ops: { mutation: MutationStrategy; crossover: CrossoverStrategy },
  ctx: EvolutionContext,
  one: (index: number, ctx: EvolutionContext) => Promise<Genotype>,
): Promise<Genotype[]> {
  const indices = Array.from({ length: Math.max(0, count) }, (_, i) => i);
  if (ops.mutation.waits || ops.crossover.waits) {
    const own = indices.map(() => createRng(Math.floor(ctx.rng() * 2 ** 32)));
    return Promise.all(indices.map((i) => one(i, { ...ctx, rng: own[i]! })));
  }
  const children: Genotype[] = [];
  for (const i of indices) children.push(await one(i, ctx));
  return children;
}
