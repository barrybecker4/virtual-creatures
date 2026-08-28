import { describe, expect, it } from 'vitest';
import { createSeedDirectGraph, asDirectGraph, createSeedSwimmer } from '../encodings/directGraph.js';
import { createSeedCppn, evaluateCppn } from '../encodings/cppn.js';
import { decode } from '../encodings/decode.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { SubtreeCrossover } from '../operators/subtreeCrossover.js';
import { TournamentSelection } from '../operators/selection.js';
import { SimpleGenerationalGA, MapElitesAlgorithm } from '../evolution/algorithms.js';
import { walkTask } from '../simulation/tasks.js';
import { createRng } from '../util/rng.js';
import type { EvolutionContext, FitnessResult, ScoredGenotype } from '../types.js';
import { applyLLMEdit, plateauMacroProbability } from '../llm/llmGuided.js';
import { applyHumanRatings } from '../operators/humanFitness.js';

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

describe('direct-graph encoding', () => {
  it('creates a connected seed genotype', () => {
    const g = createSeedDirectGraph(createRng(7));
    const data = asDirectGraph(g);
    expect(data.nodes[data.rootId]).toBeTruthy();
    expect(Object.keys(data.nodes).length).toBeGreaterThanOrEqual(3);
  });

  it('decodes into a phenotype with parts', () => {
    const g = createSeedDirectGraph(createRng(3));
    const ph = decode(g);
    expect(ph.bodyPlan.parts.length).toBeGreaterThan(0);
    expect(ph.controller.joints.length).toBe(ph.bodyPlan.parts.length);
  });

  it('swim seed has a tail paddle and two fins', () => {
    const data = asDirectGraph(createSeedSwimmer(createRng(4)));
    const nodes = Object.values(data.nodes);
    expect(nodes.length).toBe(4);
    const thin = nodes.filter((n) => Math.min(...n.dimensions) <= 0.08);
    expect(thin.length).toBeGreaterThanOrEqual(3);
  });

  it('places hinges at limb attachments, not part centers', () => {
    const ph = decode(createSeedDirectGraph(createRng(3)));
    const children = ph.bodyPlan.parts.filter((p) => p.joint);
    expect(children.length).toBeGreaterThan(0);
    for (const p of children) {
      const d = Math.hypot(
        p.position[0] - p.joint!.anchor[0],
        p.position[1] - p.joint!.anchor[1],
        p.position[2] - p.joint!.anchor[2],
      );
      expect(d).toBeGreaterThan(0.04);
    }
  });
});

describe('cppn encoding', () => {
  it('evaluates material at origin', () => {
    const g = createSeedCppn(createRng(11));
    const data = g.data as import('../types.js').CppnData;
    const out = evaluateCppn(data, { x: 0, y: 0, z: 0 });
    expect(out.material).toBeTypeOf('number');
  });

  it('decodes to at least one part', () => {
    const g = createSeedCppn(createRng(5));
    const ph = decode(g);
    expect(ph.bodyPlan.parts.length).toBeGreaterThan(0);
  });
});

describe('operators', () => {
  it('random mutation returns a new id', async () => {
    const g = createSeedDirectGraph(createRng(2));
    const mut = new RandomMutation();
    const child = await mut.mutate(g, ctx(9));
    expect(child.id).not.toBe(g.id);
    expect(child.parentIds).toContain(g.id);
  });

  it('can grow multi-segment legs and mirrored limbs early on', async () => {
    const mut = new RandomMutation();
    const ops = new Set<number>();
    let grewByTwo = false;
    let mirrored = false;
    for (let i = 0; i < 80; i++) {
      const g = createSeedDirectGraph(createRng(100 + i));
      const before = Object.keys(asDirectGraph(g).nodes).length;
      const child = await mut.mutate(g, ctx(200 + i, 0));
      const op = child.metadata?.mutationOp;
      if (typeof op === 'number') ops.add(op);
      const after = Object.keys(asDirectGraph(child).nodes).length;
      if (op === 5 && after === before + 2) grewByTwo = true;
      if (op === 6 && after > before) mirrored = true;
    }
    expect(ops.has(5) || grewByTwo).toBe(true);
    expect(ops.has(6) || mirrored).toBe(true);
  });

  it('shifts away from remove-subtree once lineage is fit', async () => {
    const mut = new RandomMutation();
    const g = createSeedDirectGraph(createRng(3));
    const richCtx: EvolutionContext = {
      ...ctx(11, 12),
      populationHistory: [[{ genotypeId: g.id, scalarFitness: 2.0 }]],
    };
    const removeHits: boolean[] = [];
    for (let i = 0; i < 40; i++) {
      const child = await mut.mutate(g, { ...richCtx, rng: createRng(50 + i) });
      removeHits.push(child.metadata?.mutationOp === 4);
    }
    expect(removeHits.filter(Boolean).length).toBe(0);
  });

  it('subtree crossover produces a child with two parents', async () => {
    const rng = createRng(4);
    const a = createSeedDirectGraph(rng);
    const b = createSeedDirectGraph(rng);
    const x = new SubtreeCrossover();
    const child = await x.crossover(a, b, ctx(8));
    expect(child.parentIds).toEqual([a.id, b.id]);
  });

  it('tournament selection prefers higher fitness', () => {
    const mk = (fit: number): ScoredGenotype => ({
      genotype: createSeedDirectGraph(createRng(fit + 1)),
      fitness: { genotypeId: 'x', scalarFitness: fit },
    });
    const pop = [mk(0.1), mk(5), mk(0.2)];
    const sel = new TournamentSelection(3);
    const picks = sel.select(pop, 20, ctx(99));
    const avg = picks.reduce((s, p) => s + p.fitness.scalarFitness, 0) / picks.length;
    expect(avg).toBeGreaterThan(2);
  });
});

describe('generational GA', () => {
  it('emits a next generation of the same size', async () => {
    const rng = createRng(42);
    const pop: ScoredGenotype[] = Array.from({ length: 6 }, () => {
      const g = createSeedDirectGraph(rng);
      const fitness: FitnessResult = { genotypeId: g.id, scalarFitness: rng() };
      return { genotype: g, fitness };
    });
    const ga = new SimpleGenerationalGA();
    const next = await ga.runGeneration(
      pop,
      {
        mutation: new RandomMutation(),
        crossover: new SubtreeCrossover(),
        selection: new TournamentSelection(2),
      },
      ctx(1, 0),
    );
    expect(next).toHaveLength(6);
  });
});

describe('MAP-Elites', () => {
  it('keeps the fitter occupant of a behavior cell', () => {
    const map = new MapElitesAlgorithm(walkTask.behaviorSpace);
    const weak: ScoredGenotype = {
      genotype: createSeedDirectGraph(createRng(1)),
      fitness: { genotypeId: 'a', scalarFitness: 1, behaviorDescriptor: [2, 0.12] },
    };
    const strong: ScoredGenotype = {
      genotype: createSeedDirectGraph(createRng(2)),
      fitness: { genotypeId: 'b', scalarFitness: 4, behaviorDescriptor: [2.1, 0.13] },
    };
    map.ingest([weak]);
    map.ingest([strong]);
    const snap = map.snapshot();
    expect(snap.occupied).toBe(1);
    expect(snap.cells[0]!.fitness).toBe(4);
    expect(snap.cells[0]!.genotype.id).toBe(strong.genotype.id);
  });

  it('places distinct behaviors in different cells', () => {
    const map = new MapElitesAlgorithm(walkTask.behaviorSpace);
    map.ingest([
      {
        genotype: createSeedDirectGraph(createRng(1)),
        fitness: { genotypeId: 'a', scalarFitness: 1, behaviorDescriptor: [0.5, 0.02] },
      },
      {
        genotype: createSeedDirectGraph(createRng(2)),
        fitness: { genotypeId: 'b', scalarFitness: 1, behaviorDescriptor: [10, 0.35] },
      },
    ]);
    const snap = map.snapshot();
    expect(snap.occupied).toBe(2);
    expect(snap.axes[0].name).toBe('Distance');
    expect(snap.axes[1].name).toBe('Limb count');
  });
});

describe('human ratings blend', () => {
  it('prefers 5-star picks when blend is 1', () => {
    const a = createSeedDirectGraph(createRng(1));
    const b = createSeedDirectGraph(createRng(2));
    const pop: ScoredGenotype[] = [
      { genotype: a, fitness: { genotypeId: a.id, scalarFitness: 10 } },
      { genotype: b, fitness: { genotypeId: b.id, scalarFitness: 1 } },
    ];
    const out = applyHumanRatings(pop, { [b.id]: 5, [a.id]: 0 }, 1);
    expect(out.find((p) => p.genotype.id === b.id)!.fitness.scalarFitness).toBeGreaterThan(
      out.find((p) => p.genotype.id === a.id)!.fitness.scalarFitness,
    );
  });

  it('leaves auto ranking unchanged when blend is 0', () => {
    const a = createSeedDirectGraph(createRng(1));
    const pop: ScoredGenotype[] = [
      { genotype: a, fitness: { genotypeId: a.id, scalarFitness: 7 } },
    ];
    const out = applyHumanRatings(pop, { [a.id]: 5 }, 0);
    expect(out[0]!.fitness.scalarFitness).toBe(7);
  });
});

describe('LLM edit application', () => {
  it('applies a structured edit with reasoning metadata', () => {
    const g = createSeedDirectGraph(createRng(1));
    const data = asDirectGraph(g);
    const nodes = Object.values(data.nodes).map((n) => ({
      id: n.id,
      shape: n.shape,
      dimensions: n.dimensions,
      joint: { type: n.joint.type, limits: n.joint.limits as [number, number] },
      children: n.children.map((c) => c.childNodeId),
    }));
    // Resize root
    const root = nodes.find((n) => n.id === data.rootId)!;
    root.dimensions = [0.5, 0.7, 0.4];
    const child = applyLLMEdit(
      g,
      { nodes, rootId: data.rootId, reasoning: 'enlarge torso for stability' },
      ctx(3),
    );
    expect(child.metadata?.llmReasoning).toBe('enlarge torso for stability');
    const cd = asDirectGraph(child);
    expect(cd.nodes[cd.rootId]!.dimensions[0]).toBe(0.5);
  });

  it('applies LLM-provided child transforms', () => {
    const g = createSeedDirectGraph(createRng(2));
    const data = asDirectGraph(g);
    const movedPos: [number, number, number] = [0.05, -0.5, 0.22];
    const nodes = Object.values(data.nodes).map((n) => ({
      id: n.id,
      shape: n.shape,
      dimensions: n.dimensions,
      joint: { type: n.joint.type, limits: n.joint.limits as [number, number] },
      children: n.children.map((c) => ({
        id: c.childNodeId,
        position:
          n.id === data.rootId && n.children[0]?.childNodeId === c.childNodeId
            ? movedPos
            : ([...c.transform.position] as [number, number, number]),
        rotation: [...c.transform.rotation] as [number, number, number, number],
      })),
    }));
    const child = applyLLMEdit(
      g,
      { nodes, rootId: data.rootId, reasoning: 'reposition first limb downward' },
      ctx(4),
    );
    const cd = asDirectGraph(child);
    const edge = cd.nodes[cd.rootId]!.children[0];
    expect(edge).toBeDefined();
    expect(edge!.transform.position).toEqual(movedPos);
  });
});

describe('plateauMacroProbability', () => {
  it('rises when fitness flattens so LLM macros can escape plateaus', () => {
    const flat: EvolutionContext = {
      ...ctx(),
      populationHistory: Array.from({ length: 6 }, () => [
        { genotypeId: 'a', scalarFitness: 1.0 },
      ]),
    };
    const rising: EvolutionContext = {
      ...ctx(),
      populationHistory: Array.from({ length: 6 }, (_, i) => [
        { genotypeId: 'a', scalarFitness: i * 0.5 },
      ]),
    };
    expect(plateauMacroProbability(flat)).toBeGreaterThan(plateauMacroProbability(rising));
    expect(plateauMacroProbability(flat)).toBeGreaterThanOrEqual(0.4);
  });

  it('uses a higher plateau macro rate for swim', () => {
    const history = Array.from({ length: 6 }, () => [{ genotypeId: 'a', scalarFitness: 15.8 }]);
    const walkFlat: EvolutionContext = { ...ctx(), populationHistory: history };
    const swimFlat: EvolutionContext = {
      ...ctx(),
      taskId: 'swim',
      taskDescription: 'swim',
      populationHistory: history,
    };
    expect(plateauMacroProbability(swimFlat)).toBeGreaterThanOrEqual(0.75);
    expect(plateauMacroProbability(swimFlat)).toBeGreaterThan(plateauMacroProbability(walkFlat));
  });
});

describe('swim generational elitism', () => {
  it('preserves a single elite on swim so near-champions can contest a slot', async () => {
    const pop: ScoredGenotype[] = Array.from({ length: 8 }, (_, i) => {
      const g = createSeedSwimmer(createRng(30 + i));
      return { genotype: g, fitness: { genotypeId: g.id, scalarFitness: 10 - i } };
    });
    const ga = new SimpleGenerationalGA(0.5, 2, 0);
    const next = await ga.runGeneration(
      pop,
      {
        mutation: new RandomMutation(),
        crossover: new SubtreeCrossover(),
        selection: new TournamentSelection(2),
      },
      { ...ctx(9), taskId: 'swim', taskDescription: 'swim' },
    );
    const preserved = next.filter((g) => g.metadata?.elitePreserved === true);
    expect(preserved.length).toBe(1);
  });
});
