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
import { createImmigrantSeed } from '../encodings/directGraph.js';
import { fitnessPlateaued } from '../llm/strategies.js';
import { uuid } from '../util/rng.js';
import { bodyAge, selectSurvivors, asNewborn } from './bodyAge.js';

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
    { name: 'Limb count', range: [0, 20] },
  ],
};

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

  /** Restore archive from a prior snapshot (run resume after sleep / reload). */
  loadSnapshot(snap: ArchiveSnapshot): void {
    this.archive.clear();
    for (const cell of snap.cells) {
      const key = `${cell.x},${cell.y}`;
      this.archive.set(key, {
        genotype: cell.genotype,
        fitness: {
          genotypeId: cell.genotype.id,
          scalarFitness: cell.fitness,
          behaviorDescriptor: cell.behaviorDescriptor,
        },
      });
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
      next.push(asNewborn(child, p1.genotype));
    }
    return next;
  }
}
