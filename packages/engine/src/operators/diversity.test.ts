import { describe, expect, it } from 'vitest';
import {
  asDirectGraph,
  createImmigrantSeed,
  createSeedCrawler,
  createSeedDualPaddleSwimmer,
  createSeedHexapod,
  createSeedMonopod,
  createSeedOctopod,
  createSeedQuadruped,
  createSeedSnake,
  createSeedSwimmer,
  createSeedTailSwimmer,
  createSeedWalker,
  createSwimSeed,
  createWalkSeed,
  listNodeIds,
} from '../encodings/directGraph.js';
import { SimpleGenerationalGA } from '../evolution/algorithms.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { SubtreeCrossover } from '../operators/subtreeCrossover.js';
import { TournamentSelection } from '../operators/selection.js';
import { motorCommand } from '../simulation/tasks.js';
import { evaluateGenotype, initRapier } from '../simulation/simulate.js';
import { createRng } from '../util/rng.js';
import type { EvolutionContext, ScoredGenotype } from '../types.js';

function ctx(seed = 1, generation = 0): EvolutionContext {
  return {
    runId: 'test',
    generation,
    populationHistory: [],
    taskDescription: 'walk',
    taskId: 'walk',
    rng: createRng(seed),
  };
}

describe('seed bank diversity', () => {
  it('provides at least 6 distinct walk morphologies', () => {
    const templates = [
      createSeedMonopod(createRng(1)).metadata?.seedTemplate,
      createSeedWalker(createRng(2)).metadata?.seedTemplate,
      createSeedQuadruped(createRng(3)).metadata?.seedTemplate,
      createSeedHexapod(createRng(4)).metadata?.seedTemplate,
      createSeedOctopod(createRng(5)).metadata?.seedTemplate,
      createSeedSnake(createRng(6)).metadata?.seedTemplate,
      createSeedCrawler(createRng(7)).metadata?.seedTemplate,
    ];
    expect(new Set(templates).size).toBe(7);
    expect(listNodeIds(asDirectGraph(createSeedMonopod(createRng(1)))).length).toBe(3);
    expect(listNodeIds(asDirectGraph(createSeedQuadruped(createRng(3)))).length).toBe(5);
    expect(listNodeIds(asDirectGraph(createSeedHexapod(createRng(4)))).length).toBe(7);
    expect(listNodeIds(asDirectGraph(createSeedOctopod(createRng(5)))).length).toBe(9);
    expect(listNodeIds(asDirectGraph(createSeedSnake(createRng(6)))).length).toBeGreaterThanOrEqual(
      5,
    );
    expect(listNodeIds(asDirectGraph(createSeedCrawler(createRng(7)))).length).toBe(5);
  });

  it('snake seed is a serial chain (depth ≥ 3 from root)', () => {
    const g = asDirectGraph(createSeedSnake(createRng(11)));
    let depth = 0;
    let current = g.rootId;
    const visited = new Set<string>();
    while (!visited.has(current)) {
      visited.add(current);
      const node = g.nodes[current]!;
      if (node.children.length === 0) break;
      depth += 1;
      current = node.children[0]!.childNodeId;
    }
    expect(depth).toBeGreaterThanOrEqual(3);
  });

  it('provides at least 3 distinct swim morphologies', () => {
    const templates = [
      createSeedSwimmer(createRng(1)).metadata?.seedTemplate,
      createSeedTailSwimmer(createRng(2)).metadata?.seedTemplate,
      createSeedDualPaddleSwimmer(createRng(3)).metadata?.seedTemplate,
    ];
    expect(new Set(templates).size).toBe(3);
    const counts = [
      listNodeIds(asDirectGraph(createSeedSwimmer(createRng(1)))).length,
      listNodeIds(asDirectGraph(createSeedTailSwimmer(createRng(2)))).length,
      listNodeIds(asDirectGraph(createSeedDualPaddleSwimmer(createRng(3)))).length,
    ];
    expect(new Set(counts).size).toBeGreaterThanOrEqual(2);
  });

  it('createWalkSeed / createSwimSeed cycle templates', () => {
    const rng = createRng(99);
    const walkTags = new Set(
      Array.from({ length: 28 }, () => createWalkSeed(rng).metadata?.seedTemplate),
    );
    const swimTags = new Set(
      Array.from({ length: 16 }, () => createSwimSeed(rng).metadata?.seedTemplate),
    );
    expect(walkTags.size).toBeGreaterThanOrEqual(5);
    expect(swimTags.size).toBeGreaterThanOrEqual(2);
  });
});

describe('gated oscillators', () => {
  it('dutyCycle 0.5 is near-zero for a portion of the cycle', () => {
    const neurons = [
      { kind: 'oscillator' as const, frequency: 1, phase: 0, amplitude: 1, dutyCycle: 0.5 },
      { kind: 'motor' as const, weight: 1 },
    ];
    const samples = Array.from({ length: 40 }, (_, i) => motorCommand(neurons, i / 40, 0));
    const active = samples.filter((v) => Math.abs(v) > 0.05).length;
    const idle = samples.filter((v) => Math.abs(v) <= 0.05).length;
    expect(idle).toBeGreaterThan(5);
    expect(active).toBeGreaterThan(5);
  });

  it('dutyCycle 1 stays continuous', () => {
    const neurons = [
      { kind: 'oscillator' as const, frequency: 1, phase: 0, amplitude: 1, dutyCycle: 1 },
      { kind: 'motor' as const, weight: 1 },
    ];
    // At t where sin is clearly nonzero
    expect(Math.abs(motorCommand(neurons, 0.25, 0))).toBeGreaterThan(0.5);
  });
});

describe('generational immigrants', () => {
  it('injects immigrants marked in metadata when fraction warrants a slot', async () => {
    const rng = createRng(5);
    const pop: ScoredGenotype[] = Array.from({ length: 20 }, (_, i) => {
      const g = createSeedWalker(createRng(10 + i));
      return {
        genotype: g,
        fitness: { genotypeId: g.id, scalarFitness: i },
      };
    });
    // 0.15 × 20 → 3 immigrant slots (seed-bank morphs)
    const ga = new SimpleGenerationalGA(0.5, 2, 0.15);
    const next = await ga.runGeneration(
      pop,
      {
        mutation: new RandomMutation(),
        crossover: new SubtreeCrossover(),
        selection: new TournamentSelection(2),
      },
      ctx(5, 0),
    );
    expect(next).toHaveLength(20);
    const immigrants = next.filter((g) => g.metadata?.immigrant === true);
    expect(immigrants.length).toBeGreaterThanOrEqual(1);
    expect(createImmigrantSeed(rng, 'walk', 1).metadata?.immigrant).toBe(true);
  });

  it('default immigrant fraction guarantees ≥1 slot for small populations', async () => {
    const pop: ScoredGenotype[] = Array.from({ length: 8 }, (_, i) => {
      const g = createSeedWalker(createRng(10 + i));
      return {
        genotype: g,
        fitness: { genotypeId: g.id, scalarFitness: i },
      };
    });
    const ga = new SimpleGenerationalGA(); // default 0.15 → max(1, floor(1.2))=1
    const next = await ga.runGeneration(
      pop,
      {
        mutation: new RandomMutation(),
        crossover: new SubtreeCrossover(),
        selection: new TournamentSelection(2),
      },
      ctx(5, 0),
    );
    expect(next).toHaveLength(8);
    expect(next.filter((g) => g.metadata?.immigrant === true).length).toBeGreaterThanOrEqual(1);
  });
});

describe('true elitism', () => {
  it('preserves top elite morphology unchanged', async () => {
    const best = createSeedWalker(createRng(3));
    const weak = createSeedCrawler(createRng(4));
    const pop: ScoredGenotype[] = [
      { genotype: best, fitness: { genotypeId: best.id, scalarFitness: 5 } },
      { genotype: weak, fitness: { genotypeId: weak.id, scalarFitness: 0.1 } },
      ...Array.from({ length: 6 }, (_, i) => {
        const g = createSeedWalker(createRng(20 + i));
        return { genotype: g, fitness: { genotypeId: g.id, scalarFitness: 0.2 } };
      }),
    ];
    const ga = new SimpleGenerationalGA(0.5, 2, 0);
    const next = await ga.runGeneration(
      pop,
      {
        mutation: new RandomMutation(),
        crossover: new SubtreeCrossover(),
        selection: new TournamentSelection(2),
      },
      ctx(17, 0),
    );
    const preserved = next.filter((g) => g.metadata?.elitePreserved === true);
    expect(preserved.length).toBe(2);
    expect(preserved.some((g) => JSON.stringify(g.data) === JSON.stringify(best.data))).toBe(
      true,
    );
    expect(preserved.every((g) => g.id !== best.id && g.id !== weak.id)).toBe(true);
  });
});

describe('offspring diversity', () => {
  it('elites preserve parent morphology while non-elites diversify', async () => {
    const base = createSeedWalker(createRng(3));
    const pop: ScoredGenotype[] = Array.from({ length: 8 }, (_, i) => {
      const g = { ...structuredClone(base), id: `clone-${i}` };
      return {
        genotype: g,
        fitness: { genotypeId: g.id, scalarFitness: 1, behaviorDescriptor: [1, 0.1] },
      };
    });
    const ga = new SimpleGenerationalGA(0.6, 2, 0);
    const next = await ga.runGeneration(
      pop,
      {
        mutation: new RandomMutation(),
        crossover: new SubtreeCrossover(),
        selection: new TournamentSelection(2),
      },
      ctx(17, 0),
    );
    const baseJson = JSON.stringify(base.data);
    const preserved = next.filter((g) => JSON.stringify(g.data) === baseJson);
    expect(preserved.length).toBeGreaterThanOrEqual(2);
    const unique = new Set(next.map((g) => JSON.stringify(g.data)));
    // Mutated offspring / different genomes exist alongside preserved elites
    expect(unique.size).toBeGreaterThan(1);
  });
});

describe('structure mutations', () => {
  it('extendLimb / chain growth appears within structure-phase mutates on a monopod', async () => {
    const mut = new RandomMutation();
    const base = createSeedMonopod(createRng(42));
    const baseCount = listNodeIds(asDirectGraph(base)).length;
    let grew = false;
    let multiSegmentTip = false;
    for (let i = 0; i < 40; i++) {
      const child = await mut.mutate(base, ctx(100 + i, 2));
      const data = asDirectGraph(child);
      const count = listNodeIds(data).length;
      expect(count).toBeLessThanOrEqual(28);
      if (count > baseCount) grew = true;
      // Tip has a child → distal extension happened somewhere in lineage of this mutate
      for (const n of Object.values(data.nodes)) {
        if (n.id === data.rootId) continue;
        if (n.children.length > 0) multiSegmentTip = true;
      }
      if (grew && multiSegmentTip) break;
    }
    expect(grew || multiSegmentTip).toBe(true);
  });
});

describe('swim episode length', () => {
  it('default swim evaluation allows longer travel than a short episode', async () => {
    await initRapier();
    const g = createSeedSwimmer(createRng(3));
    const short = await evaluateGenotype(g, 'swim', { maxSteps: 360 });
    const long = await evaluateGenotype(g, 'swim'); // default 900 for water
    expect(Number.isFinite(long.scalarFitness)).toBe(true);
    expect((long.raw?.distance ?? 0) as number).toBeGreaterThanOrEqual(
      (short.raw?.distance ?? 0) as number,
    );
  }, 60_000);
});
