import type {
  CppnData,
  CrossoverStrategy,
  EvolutionAlgorithm,
  EvolutionContext,
  Genotype,
  MutationStrategy,
  ScoredGenotype,
  SelectionStrategy,
} from '../types.js';
import type { BehaviorSpace, BehaviorAxis } from '../simulation/tasks.js';
import { createImmigrantSeed, asDirectGraph, listNodeIds } from '../encodings/directGraph.js';
import { clamp, pick, uuid } from '../util/rng.js';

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
    { name: 'Gait', range: [0, 0.4] },
  ],
};

/** Tiny perturbation so elites do not freeze the best-fitness chart. */
function lightEliteMutate(genotype: Genotype, ctx: EvolutionContext): Genotype {
  if (genotype.encoding !== 'direct-graph') {
    const clone = structuredClone(genotype);
    if (clone.encoding === 'cppn') {
      // Previously a rename-only clone — jitter one weight so elites drift too
      const data = clone.data as CppnData;
      if (data.connections.length > 0) {
        const c = pick(data.connections, ctx.rng);
        c.weight = clamp(c.weight + (ctx.rng() * 2 - 1) * 0.1, -3, 3);
      }
    }
    return {
      ...clone,
      id: uuid(ctx.rng),
      generation: ctx.generation + 1,
      parentIds: [genotype.id],
      metadata: { ...genotype.metadata, eliteMutated: true },
    };
  }
  const data = structuredClone(asDirectGraph(genotype));
  const ids = listNodeIds(data);
  if (ids.length) {
    const id = pick(ids, ctx.rng);
    const node = data.nodes[id]!;
    if (ctx.rng() < 0.5) {
      node.dimensions = [
        clamp(node.dimensions[0] + (ctx.rng() * 2 - 1) * 0.03, 0.05, 1.2),
        clamp(node.dimensions[1] + (ctx.rng() * 2 - 1) * 0.03, 0.05, 1.5),
        clamp(node.dimensions[2] + (ctx.rng() * 2 - 1) * 0.03, 0.05, 1.2),
      ];
    }
    for (const n of node.neurons) {
      if (n.frequency !== undefined) {
        n.frequency = clamp(n.frequency + (ctx.rng() * 2 - 1) * 0.05, 0.2, 1.6);
      }
      if (n.amplitude !== undefined) {
        n.amplitude = clamp(n.amplitude + (ctx.rng() * 2 - 1) * 0.05, 0.05, 1.5);
      }
      if (n.dutyCycle !== undefined) {
        n.dutyCycle = clamp(n.dutyCycle + (ctx.rng() * 2 - 1) * 0.04, 0.15, 1);
      }
    }
  }
  return {
    id: uuid(ctx.rng),
    encoding: 'direct-graph',
    data,
    parentIds: [genotype.id],
    generation: ctx.generation + 1,
    metadata: { ...genotype.metadata, eliteMutated: true },
  };
}

export class SimpleGenerationalGA implements EvolutionAlgorithm {
  constructor(
    private readonly crossoverRate = 0.6,
    private readonly eliteCount = 2,
    private readonly immigrantFraction = 0.15,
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
    const immigrantCount = Math.min(
      Math.max(0, n - 1),
      Math.max(1, Math.floor(n * this.immigrantFraction)),
    );
    const next: Genotype[] = [];

    // Elitism with light mutation so the chart can still move
    const eliteSlots = Math.min(this.eliteCount, Math.max(0, n - immigrantCount));
    for (let i = 0; i < eliteSlots; i++) {
      next.push(lightEliteMutate(sorted[i]!.genotype, ctx));
    }

    const parents = ops.selection.select(population, n * 2, ctx);
    const offspringTarget = n - immigrantCount;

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
      child = await ops.mutation.mutate(child, ctx);
      next.push(child);
    }

    const seedTask = ctx.taskId === 'swim' ? 'swim' : 'walk';
    while (next.length < n) {
      next.push(createImmigrantSeed(ctx.rng, seedTask, ctx.generation + 1));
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
