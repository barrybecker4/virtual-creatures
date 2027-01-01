import type {
  CrossoverStrategy,
  EvolutionAlgorithm,
  EvolutionContext,
  Genotype,
  MutationStrategy,
  ScoredGenotype,
  SelectionStrategy,
} from '../types.js';
import { createSeedCppn } from '../encodings/cppn.js';
import { createImmigrantSeed } from '../encodings/directGraph.js';
import { uuid } from '../util/rng.js';
import { withoutLlmNotes } from '../llm/notes.js';
import { asNewborn, selectSurvivors } from './bodyAge.js';
import { breed } from './breed.js';
import { nicheKey, nicheOf, type Niche } from './niches.js';

export interface ArchiveCellSnapshot extends Niche {
  fitness: number;
  genotype: Genotype;
  /** Generation in which this kind of body last got better. */
  improvedAt: number;
  /** Runner-up with a newer body, kept so that it has time to catch up. */
  challenger?: { fitness: number; genotype: Genotype };
}

export interface ArchiveSnapshot {
  cells: ArchiveCellSnapshot[];
  occupied: number;
}

interface Residents {
  niche: Niche;
  /** Fittest first. */
  scored: ScoredGenotype[];
  improvedAt: number;
}

export interface ZooOptions {
  /** Share of parents that come from the fittest kinds rather than from every kind alike. */
  pFittest: number;
  /** Extra weight of a kind that got better in the last few generations. */
  improvingWeight: number;
  /** Share of each generation made of untouched winners sent back to practise. */
  polish: number;
  /** Share of each generation made of unrelated newcomers. */
  newcomers: number;
  crossoverRate: number;
  /** Creatures kept per kind; the second must have a newer body than the winner. */
  depth: 1 | 2;
  /**
   * Test would-be winners again from a slightly different start, so that one lucky run cannot
   * hold a place for good.
   */
  retest: boolean;
  /** Scores below this share of the zoo's best are not worth confirming. */
  retestAbove: number;
}

export const ZOO_DEFAULTS: ZooOptions = {
  pFittest: 0.3,
  improvingWeight: 1,
  polish: 0.3,
  newcomers: 0.2,
  crossoverRate: 0.3,
  depth: 1,
  retest: true,
  retestAbove: 0.15,
};

const RECENT = 3;

/** Keeps the best creature of every kind of body (MAP-Elites) and breeds from all of them. */
export class MapElitesAlgorithm implements EvolutionAlgorithm {
  private archive = new Map<string, Residents>();

  constructor(
    /** Whether creatures practise, which makes sending winners back for more worthwhile. */
    private readonly practises = false,
    private readonly options: ZooOptions = ZOO_DEFAULTS,
  ) {}

  /** The winners, fittest first. */
  winners(): ScoredGenotype[] {
    return [...this.archive.values()]
      .map((r) => r.scored[0]!)
      .sort((a, b) => b.fitness.scalarFitness - a.fitness.scalarFitness);
  }

  ingest(scored: ScoredGenotype[], generation = 0): void {
    for (const s of scored) this.admit(s, generation);
  }

  /** Creatures whose score would win a place, and so needs confirming. */
  contenders(scored: ScoredGenotype[]): ScoredGenotype[] {
    if (!this.options.retest) return [];
    const best = Math.max(...[...this.winners(), ...scored].map((s) => s.fitness.scalarFitness));
    return scored.filter((s) => {
      const winner = this.archive.get(nicheKey(nicheOf(s.genotype)))?.scored[0];
      const score = s.fitness.scalarFitness;
      return score > (winner?.fitness.scalarFitness ?? 0) && score >= best * this.options.retestAbove;
    });
  }

  private admit(s: ScoredGenotype, generation: number): void {
    const niche = nicheOf(s.genotype);
    const key = nicheKey(niche);
    const home = this.archive.get(key);
    if (!home) {
      this.archive.set(key, { niche, scored: [s], improvedAt: generation });
      return;
    }
    if (home.scored.some((r) => r.genotype.id === s.genotype.id)) return;
    // On a tie the resident stays
    if (s.fitness.scalarFitness > home.scored[0]!.fitness.scalarFitness) home.improvedAt = generation;
    home.scored = selectSurvivors([...home.scored, s], this.options.depth);
  }

  /** Cells are filed again by body, so archives saved under other categories still load. */
  loadSnapshot(snap: ArchiveSnapshot): void {
    this.archive.clear();
    for (const { genotype, fitness, improvedAt, challenger } of snap.cells) {
      for (const c of [{ genotype, fitness }, ...(challenger ? [challenger] : [])]) {
        this.admit(
          { genotype: c.genotype, fitness: { genotypeId: c.genotype.id, scalarFitness: c.fitness } },
          improvedAt ?? 0,
        );
      }
    }
  }

  snapshot(): ArchiveSnapshot {
    const cells = [...this.archive.values()].map(({ niche, scored: [best, second], improvedAt }) => ({
      ...niche,
      fitness: best!.fitness.scalarFitness,
      genotype: best!.genotype,
      improvedAt,
      ...(second ? { challenger: { fitness: second.fitness.scalarFitness, genotype: second.genotype } } : {}),
    }));
    return { cells, occupied: cells.length };
  }

  /** Every kind gets an even chance, a little more if it is on the rise. */
  private pickParent(generation: number, rng: () => number): ScoredGenotype {
    const homes = [...this.archive.values()];
    const from = (home: Residents) => home.scored[Math.floor(rng() * home.scored.length)]!;
    if (rng() < this.options.pFittest) {
      let best = homes[Math.floor(rng() * homes.length)]!;
      for (let i = 1; i < 3; i++) {
        const other = homes[Math.floor(rng() * homes.length)]!;
        if (other.scored[0]!.fitness.scalarFitness > best.scored[0]!.fitness.scalarFitness) best = other;
      }
      return from(best);
    }
    const weights = homes.map((h) => 1 + (generation - h.improvedAt < RECENT ? this.options.improvingWeight : 0));
    let at = rng() * weights.reduce((a, b) => a + b, 0);
    return from(homes[weights.findIndex((w) => (at -= w) < 0)] ?? homes[homes.length - 1]!);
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
    const { rng } = ctx;
    const n = population.length;
    // Stars steer who breeds, not who holds a place in the zoo, which goes by score alone
    const rated = population.some((p) => (p.fitness.raw?.humanRating ?? 0) > 0);
    const chosen = rated ? ops.selection.select(population, n * 2, ctx) : [];
    const parent = (rng: () => number) =>
      rated ? chosen[Math.floor(rng() * chosen.length)]! : this.pickParent(ctx.generation, rng);

    const next: Genotype[] = [];
    const newcomers = Math.round(n * this.options.newcomers);
    const polished = this.practises ? Math.round(n * this.options.polish) : 0;

    const children = await breed(n - newcomers, ops, ctx, async (i, ctx) => {
      const { rng } = ctx;
      const p1 = parent(rng);
      const copy: Genotype = {
        ...structuredClone(p1.genotype),
        id: uuid(rng),
        parentIds: [p1.genotype.id],
        generation: ctx.generation + 1,
        metadata: withoutLlmNotes(p1.genotype.metadata),
      };
      if (i < polished) return this.withRival(asNewborn(copy, p1.genotype));
      const p2 = rng() < this.options.crossoverRate ? parent(rng) : undefined;
      const child = p2 ? await ops.crossover.crossover(p1.genotype, p2.genotype, ctx) : copy;
      const best = p1.fitness.scalarFitness;
      child.metadata = { ...child.metadata, parentFitness: best, lineageBest: best, lineagePeakFitness: best };
      const mutant = await ops.mutation.mutate(child, ctx);
      // Name the real parents, not the unmutated child in between
      const parentIds = [p1, ...(p2 ? [p2] : [])].map((p) => p.genotype.id);
      return this.withRival(asNewborn({ ...mutant, parentIds }, p1.genotype));
    });
    next.push(...children);
    while (next.length < n) {
      const seedTask = ctx.taskId === 'swim' ? 'swim' : 'walk';
      // A newcomer of another encoding would fill places that this run's own bodies never compete for
      next.push(
        ctx.encoding === 'cppn'
          ? createSeedCppn(rng, ctx.generation + 1)
          : createImmigrantSeed(rng, seedTask, ctx.generation + 1, ctx.rhythm, ctx.encoding),
      );
    }
    return next;
  }

  /** A creature competes with the winner of its own kind, whatever its parent was. */
  private withRival(child: Genotype): Genotype {
    const rival = this.archive.get(nicheKey(nicheOf(child)))?.scored[0];
    return { ...child, metadata: { ...child.metadata, scoreToBeat: rival?.fitness.scalarFitness ?? 0 } };
  }
}
