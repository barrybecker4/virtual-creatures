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

/**
 * k-NN novelty in behavior-descriptor space (Lehman & Stanley).
 *
 * Novelty is measured against the current population AND a persistent archive
 * of past behaviors, so re-discovering an old behavior is not rewarded.
 * Descriptor dimensions are normalized by their observed spread so a
 * large-unit axis (e.g. distance in meters) cannot swamp a small-unit axis
 * (e.g. gait rate in [0,1]).
 */
export class NoveltySearchSelection implements SelectionStrategy {
  readonly name = 'novelty';

  private archive: number[][] = [];

  constructor(
    private readonly k = 3,
    private readonly tournamentK = 3,
    private readonly archiveAddProbability = 0.1,
    private readonly archiveCapacity = 400,
  ) {}

  getArchiveSize(): number {
    return this.archive.length;
  }

  /** Per-dimension 1/(max-min) over all reference points (1 when degenerate). */
  private static dimScales(points: number[][], dim: number): number[] {
    const scales: number[] = [];
    for (let d = 0; d < dim; d++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of points) {
        const v = p[d] ?? 0;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const span = hi - lo;
      scales.push(span > 1e-9 ? 1 / span : 1);
    }
    return scales;
  }

  select(population: ScoredGenotype[], n: number, ctx: EvolutionContext): ScoredGenotype[] {
    if (population.length === 0) return [];

    const bds = population.map((p) => p.fitness.behaviorDescriptor);
    const dim = bds.find((b) => b && b.length > 0)?.length ?? 0;

    const popPoints: Array<{ index: number; bd: number[] }> = [];
    bds.forEach((bd, index) => {
      if (bd && bd.length === dim && dim > 0) popPoints.push({ index, bd });
    });
    const archivePoints = this.archive.filter((a) => a.length === dim);
    const scales = NoveltySearchSelection.dimScales(
      [...popPoints.map((p) => p.bd), ...archivePoints],
      dim,
    );

    const dist = (a: number[], b: number[]): number => {
      let d = 0;
      for (let i = 0; i < dim; i++) {
        const diff = ((a[i] ?? 0) - (b[i] ?? 0)) * scales[i]!;
        d += diff * diff;
      }
      return Math.sqrt(d);
    };

    const scored = population.map((p, index) => {
      const bd = bds[index];
      // No descriptor → no novelty signal (never fall back to raw fitness,
      // whose scale would dominate the tournament)
      if (!bd || bd.length !== dim || dim === 0) return { p, novelty: 0 };
      const dists: number[] = [];
      for (const other of popPoints) {
        if (other.index === index) continue;
        dists.push(dist(bd, other.bd));
      }
      for (const a of archivePoints) dists.push(dist(bd, a));
      if (dists.length === 0) return { p, novelty: 0 };
      dists.sort((a, b) => a - b);
      const knn = dists.slice(0, this.k);
      return { p, novelty: knn.reduce((s, v) => s + v, 0) / knn.length };
    });

    // Grow the archive: always keep the most novel behavior of this call,
    // plus a random sample (Lehman & Stanley-style archive maintenance)
    let mostNovel: { bd: number[]; novelty: number } | undefined;
    for (const s of scored) {
      const bd = s.p.fitness.behaviorDescriptor;
      if (!bd || bd.length !== dim || dim === 0) continue;
      if (!mostNovel || s.novelty > mostNovel.novelty) {
        mostNovel = { bd, novelty: s.novelty };
      }
    }
    if (mostNovel) this.archive.push([...mostNovel.bd]);
    for (const s of scored) {
      const bd = s.p.fitness.behaviorDescriptor;
      if (!bd || bd.length !== dim || dim === 0) continue;
      if (ctx.rng() < this.archiveAddProbability) this.archive.push([...bd]);
    }
    if (this.archive.length > this.archiveCapacity) {
      this.archive = this.archive.slice(this.archive.length - this.archiveCapacity);
    }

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
