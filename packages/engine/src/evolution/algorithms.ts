import type {
  CrossoverStrategy,
  EvolutionAlgorithm,
  EvolutionContext,
  Genotype,
  MutationStrategy,
  ScoredGenotype,
  SelectionStrategy,
} from '../types.js';
import type { BehaviorSpace, BehaviorAxis } from '../simulation/tasks.js';

export interface ArchiveCellSnapshot {
  x: number;
  y: number;
  fitness: number;
  behaviorDescriptor: number[];
  genotype: Genotype;
}

export interface ArchiveSnapshot {
  binsPerDim: number;
  axes: [BehaviorAxis, BehaviorAxis];
  cells: ArchiveCellSnapshot[];
  occupied: number;
}

const DEFAULT_SPACE: BehaviorSpace = {
  binsPerDim: 10,
  axes: [
    { name: 'Distance', range: [0, 12] },
    { name: 'Peak height', range: [0, 3] },
  ],
};

export class SimpleGenerationalGA implements EvolutionAlgorithm {
  constructor(
    private readonly crossoverRate = 0.6,
    private readonly eliteCount = 2,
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
    const next: Genotype[] = [];

    // Elitism
    for (let i = 0; i < Math.min(this.eliteCount, sorted.length); i++) {
      next.push({
        ...structuredClone(sorted[i]!.genotype),
        // keep id for elite continuity in lineage display
        generation: ctx.generation + 1,
      });
    }

    const parents = ops.selection.select(population, n * 2, ctx);

    while (next.length < n) {
      const p1 = parents[Math.floor(ctx.rng() * parents.length)]!;
      const p2 = parents[Math.floor(ctx.rng() * parents.length)]!;
      let child: Genotype;
      if (ctx.rng() < this.crossoverRate) {
        child = await ops.crossover.crossover(p1.genotype, p2.genotype, ctx);
      } else {
        child = structuredClone(p1.genotype);
        child = {
          ...child,
          id: child.id, // will be replaced by mutation
          parentIds: [p1.genotype.id],
          generation: ctx.generation + 1,
        };
      }
      child = await ops.mutation.mutate(child, ctx);
      next.push(child);
    }

    return next.slice(0, n);
  }
}

/** MAP-Elites archive keyed by discretized behavior descriptor. */
export class MapElitesAlgorithm implements EvolutionAlgorithm {
  private archive = new Map<string, ScoredGenotype>();

  constructor(private readonly space: BehaviorSpace = DEFAULT_SPACE) {}

  getArchive(): Map<string, ScoredGenotype> {
    return this.archive;
  }

  private bins(): number {
    return this.space.binsPerDim;
  }

  private binIndex(value: number, axis: BehaviorAxis): number {
    const [lo, hi] = axis.range;
    const t = Math.max(0, Math.min(0.999, (value - lo) / (hi - lo || 1)));
    return Math.floor(t * this.bins());
  }

  cellCoords(bd: number[] | undefined): { x: number; y: number } {
    const x = this.binIndex(bd?.[0] ?? 0, this.space.axes[0]);
    const y = this.binIndex(bd?.[1] ?? 0, this.space.axes[1]);
    return { x, y };
  }

  private cellKey(bd: number[] | undefined): string {
    const { x, y } = this.cellCoords(bd);
    return `${x},${y}`;
  }

  ingest(scored: ScoredGenotype[]): void {
    for (const s of scored) {
      const key = this.cellKey(s.fitness.behaviorDescriptor);
      const existing = this.archive.get(key);
      if (!existing || s.fitness.scalarFitness > existing.fitness.scalarFitness) {
        this.archive.set(key, s);
      }
    }
  }

  snapshot(): ArchiveSnapshot {
    const cells: ArchiveCellSnapshot[] = [];
    for (const elite of this.archive.values()) {
      const { x, y } = this.cellCoords(elite.fitness.behaviorDescriptor);
      cells.push({
        x,
        y,
        fitness: elite.fitness.scalarFitness,
        behaviorDescriptor: elite.fitness.behaviorDescriptor ?? [0, 0],
        genotype: elite.genotype,
      });
    }
    return {
      binsPerDim: this.bins(),
      axes: this.space.axes,
      cells,
      occupied: cells.length,
    };
  }

  async runGeneration(
    population: ScoredGenotype[],
    ops: {
      mutation: MutationStrategy;
      crossover: CrossoverStrategy;
      selection: SelectionStrategy;
    },
    ctx: EvolutionContext,
  ): Promise<Genotype[]> {
    this.ingest(population);
    const elites = [...this.archive.values()];
    const pool = elites.length > 0 ? elites : population;
    const n = population.length;
    const next: Genotype[] = [];

    const parents = ops.selection.select(pool, n * 2, ctx);
    while (next.length < n) {
      const p1 = parents[Math.floor(ctx.rng() * parents.length)]!;
      const p2 = parents[Math.floor(ctx.rng() * parents.length)]!;
      let child =
        ctx.rng() < 0.5
          ? await ops.crossover.crossover(p1.genotype, p2.genotype, ctx)
          : await ops.mutation.mutate(p1.genotype, ctx);
      if (ctx.rng() < 0.7) child = await ops.mutation.mutate(child, ctx);
      next.push(child);
    }
    return next;
  }
}
