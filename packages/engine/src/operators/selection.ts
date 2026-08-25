import type { EvolutionContext, ScoredGenotype, SelectionStrategy } from '../types.js';
import { pick } from '../util/rng.js';

export class TournamentSelection implements SelectionStrategy {
  readonly name = 'tournament';

  constructor(private readonly k = 3) {}

  select(population: ScoredGenotype[], n: number, ctx: EvolutionContext): ScoredGenotype[] {
    if (population.length === 0) return [];
    const out: ScoredGenotype[] = [];
    for (let i = 0; i < n; i++) {
      let best = pick(population, ctx.rng);
      for (let t = 1; t < this.k; t++) {
        const cand = pick(population, ctx.rng);
        if (cand.fitness.scalarFitness > best.fitness.scalarFitness) best = cand;
      }
      out.push(best);
    }
    return out;
  }
}

/** k-NN novelty in behavior-descriptor space (Lehman & Stanley). */
export class NoveltySearchSelection implements SelectionStrategy {
  readonly name = 'novelty';

  constructor(
    private readonly k = 3,
    private readonly tournamentK = 3,
  ) {}

  private novelty(individual: ScoredGenotype, population: ScoredGenotype[]): number {
    const bd = individual.fitness.behaviorDescriptor;
    if (!bd || bd.length === 0) return individual.fitness.scalarFitness;

    const dists: number[] = [];
    for (const other of population) {
      if (other.genotype.id === individual.genotype.id) continue;
      const ob = other.fitness.behaviorDescriptor;
      if (!ob || ob.length !== bd.length) continue;
      let d = 0;
      for (let i = 0; i < bd.length; i++) {
        const diff = (bd[i] ?? 0) - (ob[i] ?? 0);
        d += diff * diff;
      }
      dists.push(Math.sqrt(d));
    }
    dists.sort((a, b) => a - b);
    const knn = dists.slice(0, this.k);
    if (knn.length === 0) return 0;
    return knn.reduce((s, v) => s + v, 0) / knn.length;
  }

  select(population: ScoredGenotype[], n: number, ctx: EvolutionContext): ScoredGenotype[] {
    if (population.length === 0) return [];
    const scored = population.map((p) => ({
      p,
      novelty: this.novelty(p, population),
    }));
    const out: ScoredGenotype[] = [];
    for (let i = 0; i < n; i++) {
      let best = pick(scored, ctx.rng);
      for (let t = 1; t < this.tournamentK; t++) {
        const cand = pick(scored, ctx.rng);
        if (cand.novelty > best.novelty) best = cand;
      }
      out.push(best.p);
    }
    return out;
  }
}
