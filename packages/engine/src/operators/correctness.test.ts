import { describe, expect, it } from 'vitest';
import {
  asDirectGraph,
  createSeedDualPaddleSwimmer,
  createSeedQuadruped,
  createSeedTailSwimmer,
  createSeedWalker,
  createWalkSeed,
  listNodeIds,
} from '../encodings/directGraph.js';
import { createSeedCppn } from '../encodings/cppn.js';
import { decode } from '../encodings/decode.js';
import { RandomMutation } from './randomMutation.js';
import { SubtreeCrossover } from './subtreeCrossover.js';
import { TournamentSelection } from './selection.js';
import { SimpleGenerationalGA } from '../evolution/algorithms.js';
import { createRng } from '../util/rng.js';
import type {
  BodyNode,
  EvolutionContext,
  Genotype,
  ScoredGenotype,
} from '../types.js';

function ctx(seed = 1, generation = 0, taskId = 'walk'): EvolutionContext {
  return {
    runId: 'test',
    generation,
    populationHistory: [],
    taskDescription: taskId,
    taskId,
    rng: createRng(seed),
  };
}

function node(
  id: string,
  jointType: BodyNode['joint']['type'],
  neurons: BodyNode['neurons'] = [],
): BodyNode {
  return {
    id,
    shape: 'box',
    dimensions: [0.3, 0.3, 0.3],
    joint: { type: jointType, limits: [-0.8, 0.8], axis: [0, 0, 1] },
    children: [],
    neurons,
  };
}

/** Torso with one dead limb: fixed joint, no neurons — cannot move at all. */
function fixedLimbGenotype(): Genotype {
  const torso = node('t', 'fixed');
  const limb = node('l', 'fixed');
  torso.children.push({
    childNodeId: 'l',
    transform: { position: [0, -0.3, 0], rotation: [0, 0, 0, 1] },
  });
  return {
    id: 'g-fixed',
    encoding: 'direct-graph',
    data: { rootId: 't', nodes: { t: torso, l: limb } },
    parentIds: [],
    generation: 0,
  };
}

/** Linear chain of n hinged nodes with oscillator+motor neurons. */
function chainGenotype(n: number): Genotype {
  const nodes: Record<string, BodyNode> = {};
  for (let i = 0; i < n; i++) {
    nodes[`n${i}`] = node(`n${i}`, i === 0 ? 'fixed' : 'hinge', [
      { kind: 'oscillator', frequency: 0.8, phase: 0, amplitude: 0.6, dutyCycle: 0.5 },
      { kind: 'motor', weight: 0.8 },
    ]);
    if (i > 0) {
      nodes[`n${i - 1}`]!.children.push({
        childNodeId: `n${i}`,
        transform: { position: [0, -0.3, 0], rotation: [0, 0, 0, 1] },
      });
    }
  }
  return {
    id: 'g-chain',
    encoding: 'direct-graph',
    data: { rootId: 'n0', nodes },
    parentIds: [],
    generation: 0,
  };
}

describe('RandomMutation never silently clones', () => {
  const mut = new RandomMutation();

  it('always changes walk-seed genomes', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const g = createWalkSeed(createRng(seed));
      const child = await mut.mutate(g, ctx(seed * 7 + 1));
      expect(child.id).not.toBe(g.id);
      expect(JSON.stringify(child.data)).not.toBe(JSON.stringify(g.data));
    }
  });

  it('always changes 3-node swimmers (remove-op used to be a guaranteed no-op)', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const g =
        seed % 2 === 0
          ? createSeedTailSwimmer(createRng(seed))
          : createSeedDualPaddleSwimmer(createRng(seed));
      const child = await mut.mutate(g, ctx(seed * 13 + 5, 0, 'swim'));
      expect(JSON.stringify(child.data)).not.toBe(JSON.stringify(g.data));
    }
  });

  it('still mutates at the node cap instead of no-op add-limb', async () => {
    const g = chainGenotype(28);
    for (let seed = 1; seed <= 20; seed++) {
      const child = await mut.mutate(g, ctx(seed * 3 + 2));
      expect(JSON.stringify(child.data)).not.toBe(JSON.stringify(g.data));
      expect(listNodeIds(asDirectGraph(child)).length).toBeLessThanOrEqual(28);
    }
  });

  it('never removes so much that fewer than 2 nodes remain', async () => {
    let g = createSeedTailSwimmer(createRng(9));
    for (let i = 0; i < 60; i++) {
      g = await mut.mutate(g, ctx(1000 + i, i, 'swim'));
      const data = asDirectGraph(g);
      expect(data.nodes[data.rootId]).toBeTruthy();
      expect(listNodeIds(data).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('always changes CPPN genomes', async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const g = createSeedCppn(createRng(seed));
      const child = await mut.mutate(g, ctx(seed * 11 + 3));
      expect(JSON.stringify(child.data)).not.toBe(JSON.stringify(g.data));
    }
  });
});

describe('joint revival mutation', () => {
  it('converts dead fixed-joint limbs into actuated hinges with oscillator+motor', async () => {
    const mut = new RandomMutation();
    let revived = 0;
    for (let seed = 1; seed <= 80; seed++) {
      const child = await mut.mutate(fixedLimbGenotype(), ctx(seed));
      const limb = asDirectGraph(child).nodes['l'];
      if (!limb) continue; // limb resized away is impossible; only present or intact
      if (limb.joint.type === 'hinge') {
        revived += 1;
        expect(limb.neurons.some((n) => n.kind === 'oscillator')).toBe(true);
        expect(limb.neurons.some((n) => n.kind === 'motor')).toBe(true);
      }
    }
    // Joint op has ~26% share here; over 80 trials a conversion must occur
    expect(revived).toBeGreaterThan(0);
  });
});

describe('subtree crossover geometry', () => {
  it('reuses real attachment transforms instead of a hardcoded offset', async () => {
    const x = new SubtreeCrossover();
    for (let seed = 1; seed <= 30; seed++) {
      const a = createSeedWalker(createRng(seed));
      const b = createSeedQuadruped(createRng(seed + 100));
      const allowed = new Set<string>();
      for (const parent of [a, b]) {
        for (const n of Object.values(asDirectGraph(parent).nodes)) {
          for (const e of n.children) allowed.add(JSON.stringify(e.transform.position));
        }
      }
      const child = await x.crossover(a, b, ctx(seed * 17 + 1));
      for (const n of Object.values(asDirectGraph(child).nodes)) {
        for (const e of n.children) {
          expect(allowed.has(JSON.stringify(e.transform.position))).toBe(true);
        }
      }
    }
  });
});

describe('decode isolation', () => {
  it('phenotype neurons are copies, not aliases of the genotype', () => {
    const g = createSeedWalker(createRng(4));
    const before = JSON.stringify(g.data);
    const ph = decode(g);
    for (const j of ph.controller.joints) {
      for (const n of j.neurons) {
        if (n.frequency !== undefined) n.frequency = 999;
        if (n.weight !== undefined) n.weight = 999;
      }
    }
    expect(JSON.stringify(g.data)).toBe(before);
  });
});

describe('generational GA identity hygiene', () => {
  it('produces a next generation with unique ids, none reused from parents', async () => {
    const rng = createRng(21);
    const pop: ScoredGenotype[] = Array.from({ length: 10 }, (_, i) => {
      const g = createSeedWalker(createRng(50 + i));
      return { genotype: g, fitness: { genotypeId: g.id, scalarFitness: rng() } };
    });
    const ga = new SimpleGenerationalGA(0.5, 2, 0.15);
    const next = await ga.runGeneration(
      pop,
      {
        mutation: new RandomMutation(),
        crossover: new SubtreeCrossover(),
        selection: new TournamentSelection(2),
      },
      ctx(7),
    );
    const ids = next.map((g) => g.id);
    expect(new Set(ids).size).toBe(next.length);
    const parentIds = new Set(pop.map((p) => p.genotype.id));
    for (const id of ids) expect(parentIds.has(id)).toBe(false);
  });
});
