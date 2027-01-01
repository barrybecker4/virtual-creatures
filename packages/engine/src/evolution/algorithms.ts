import type {
  CrossoverStrategy,
  EvolutionAlgorithm,
  EvolutionContext,
  Genotype,
  MutationStrategy,
  ScoredGenotype,
  SelectionStrategy,
} from '../types.js';
import { createImmigrantSeed } from '../encodings/directGraph.js';
import { fitnessPlateaued } from '../llm/strategies.js';
import { uuid } from '../util/rng.js';
import { bodyAge, selectSurvivors, asNewborn } from './bodyAge.js';

/** Carry an elite forward unchanged (new id only) so best fitness cannot regress. */
function preserveElite(genotype: Genotype, ctx: EvolutionContext): Genotype {
  const meta = stripEliteMetadata(genotype.metadata);
  const prevPeak =
    typeof meta.lineagePeakFitness === 'number'
      ? meta.lineagePeakFitness
      : typeof meta.lineageBest === 'number'
        ? meta.lineageBest
        : 0;
  return {
    ...structuredClone(genotype),
    id: uuid(ctx.rng),
    generation: ctx.generation + 1,
    parentIds: [genotype.id],
    metadata: {
      ...meta,
      elitePreserved: true,
      bodyAge: bodyAge(genotype) + 1,
      lineageBest: prevPeak,
      lineagePeakFitness: prevPeak,
    },
  };
}

function stripEliteMetadata(meta?: Record<string, unknown>): Record<string, unknown> {
  if (!meta) return {};
  const { llmReasoning: _, ...rest } = meta;
  return { ...rest };
}

export class SimpleGenerationalGA implements EvolutionAlgorithm {
  constructor(
    private readonly crossoverRate = 0.6,
    private readonly eliteCount = 2,
    /** Immigrant injection from the task seed bank (default ~15%). */
    private readonly immigrantFraction = 0.15,
    /**
     * Share of the population that lives on, chosen by fitness and body age together, in
     * place of the plain top few. 0 = off.
     */
    private readonly survivorFraction = 0,
  ) {}

  async runGeneration(
    population: ScoredGenotype[],
    ops: {
      mutation: MutationStrategy;
      crossover: CrossoverStrategy;
      selection: SelectionStrategy;
    },
    ctx: EvolutionContext,
  ): Promise<Genotype[]> {
    const n = population.length;
    const sorted = [...population].sort(
      (a, b) => b.fitness.scalarFitness - a.fitness.scalarFitness,
    );
    // Swim: keep a single elite so one slot stays open for a mutated near-champion
    const survivorCount = Math.round(n * this.survivorFraction);
    const eliteCount =
      survivorCount > 0
        ? survivorCount
        : ctx.taskId === 'swim'
          ? Math.min(1, this.eliteCount)
          : this.eliteCount;
    // Guarantee ≥1 immigrant when population has room beyond elites
    const immigrantCount = Math.min(
      Math.max(0, n - eliteCount),
      Math.max(n > eliteCount ? 1 : 0, Math.floor(n * this.immigrantFraction)),
    );
    const next: Genotype[] = [];

    // True elitism: copy top individuals verbatim so peak fitness is preserved
    const eliteSlots = Math.min(eliteCount, Math.max(0, n - immigrantCount));
    const kept = survivorCount > 0 ? selectSurvivors(population, eliteSlots) : sorted.slice(0, eliteSlots);
    for (const s of kept) next.push(preserveElite(s.genotype, ctx));

    const parents = ops.selection.select(population, n * 2, ctx);
    const offspringTarget = n - immigrantCount;
    const doubleMutate = ctx.taskId === 'swim' && fitnessPlateaued(ctx, 3);

    while (next.length < offspringTarget) {
      const p1 = parents[Math.floor(ctx.rng() * parents.length)]!;
      const p2 = parents[Math.floor(ctx.rng() * parents.length)]!;
      let child: Genotype;
      if (ctx.rng() < this.crossoverRate) {
        child = await ops.crossover.crossover(p1.genotype, p2.genotype, ctx);
      } else {
        // Clone must get its own id — reusing the parent id created duplicate
        // ids in the population (confusing novelty's self-comparison skip)
        child = {
          ...structuredClone(p1.genotype),
          id: uuid(ctx.rng),
          parentIds: [p1.genotype.id],
          generation: ctx.generation + 1,
        };
      }
      const parentFits = [p1.fitness.scalarFitness, p2.fitness.scalarFitness];
      const parentFitness = Math.max(...parentFits);
      const lineageBest = Math.max(
        parentFitness,
        typeof child.metadata?.lineageBest === 'number' ? child.metadata.lineageBest : 0,
        typeof child.metadata?.lineagePeakFitness === 'number'
          ? child.metadata.lineagePeakFitness
          : 0,
      );
      child = {
        ...child,
        metadata: {
          ...child.metadata,
          parentFitness,
          lineageBest,
          lineagePeakFitness: lineageBest,
        },
      };
      child = await ops.mutation.mutate(child, ctx);
      if (doubleMutate) {
        child = await ops.mutation.mutate(child, ctx);
      }
      next.push(asNewborn(child, p1.genotype));
    }

    const seedTask = ctx.taskId === 'swim' ? 'swim' : 'walk';
    while (next.length < n) {
      const immigrant = createImmigrantSeed(ctx.rng, seedTask, ctx.generation + 1, ctx.rhythm, ctx.encoding);
      next.push(immigrant);
    }

    return next.slice(0, n);
  }
}
