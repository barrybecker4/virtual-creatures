import { describe, expect, it } from 'vitest';
import { parseGenotypeEdit } from '@vc/shared';
import { createNodeEvaluator } from '../cli/nodeEvaluator.js';
import { sameBody } from '../evolution/bodyAge.js';
import { inProcessEvaluator } from '../evolution/evaluator.js';
import { learnController } from '../evolution/learning.js';
import { runEvolution, type EvolutionResumeState, type RunConfig } from '../evolution/runner.js';
import { applyLLMEdit } from '../llm/genotypeEdit.js';
import { buildMutationPrompt, serializeGenotypeForLLM } from '../llm/prompts.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { SubtreeCrossover } from '../operators/subtreeCrossover.js';
import type { DirectGraphData, EvolutionContext, FitnessResult, Genotype, RhythmKind } from '../types.js';
import { createRng } from '../util/rng.js';
import { asDirectGraph, createSeedDirectGraph, createWalkSeed, DirectGraphEditor } from './directGraph.js';
import { applyGait, linkedDrive, mutateRhythm, withRhythm, wrapPhase } from './rhythmGenes.js';

const ctx = (seed: number, taskId = 'walk'): EvolutionContext => ({
  runId: 'test',
  generation: 0,
  populationHistory: [],
  taskDescription: taskId,
  taskId,
  rng: createRng(seed),
});
const seeded = (seed: number, rhythm: RhythmKind = 'sensing', variant: 'walker' | 'swimmer' = 'walker') =>
  createSeedDirectGraph(createRng(seed), 0, variant, rhythm);

/** Every joint follows the shared beat, with sane values and its senses if the body has them. */
function expectLinked(data: DirectGraphData) {
  expect(data.rhythm).toBeDefined();
  for (const node of Object.values(data.nodes)) {
    if (node.id === data.rootId) continue;
    expect(node.neurons.map((n) => n.kind)).toEqual(['linked']);
    const d = linkedDrive(node)!;
    expect(d.delay).toBeGreaterThanOrEqual(0);
    expect(d.delay).toBeLessThanOrEqual(2 * Math.PI);
    expect(typeof d.touchPhase === 'number').toBe(!!data.rhythm!.sensing);
  }
}
const apart = (a: number, b: number) => Math.abs(wrapPhase(a - b + Math.PI) - Math.PI);

describe('linked rhythm genes', () => {
  it('survive any run of mutations and crossovers', async () => {
    const mutation = new RandomMutation();
    const crossover = new SubtreeCrossover();
    for (const variant of ['walker', 'swimmer'] as const) {
      const c = ctx(5, variant === 'swimmer' ? 'swim' : 'walk');
      let g = seeded(1, 'sensing', variant);
      for (let i = 0; i < 80; i++) {
        g = await mutation.mutate(g, c);
        if (i % 5 === 0) g = await crossover.crossover(g, seeded(i + 2, 'sensing', variant), c);
        expectLinked(asDirectGraph(g));
      }
    }
  });

  it('join the shared beat when one parent keeps separate clocks', async () => {
    for (const [a, b] of [[seeded(1), seeded(2, 'separate')], [seeded(3, 'separate'), seeded(4)]] as const) {
      const before = JSON.stringify([a, b]);
      expectLinked(asDirectGraph(await new SubtreeCrossover().crossover(a, b, ctx(1))));
      expect(JSON.stringify([a, b])).toBe(before);
    }
  });

  it('time a trot on four legs: diagonal pairs together, neighbours opposite', () => {
    const rng = createRng(2);
    const data = asDirectGraph(withRhythm(createWalkSeed(rng, 0, 'quad'), 'linked', rng));
    applyGait(data, 'alternate', rng);
    const legs = data.nodes[data.rootId]!.children.map((e) => ({
      x: e.reflection ? -e.transform.position[0] : e.transform.position[0],
      z: e.transform.position[2],
      delay: linkedDrive(data.nodes[e.childNodeId]!)!.delay!,
    }));
    for (const a of legs) {
      for (const b of legs) {
        if (a === b) continue;
        const diagonal = a.x * b.x < 0 && a.z * b.z < 0;
        const gap = apart(a.delay, b.delay);
        if (diagonal) expect(gap).toBeLessThan(0.5);
        else expect(gap).toBeGreaterThan(Math.PI - 0.5);
      }
    }
  });

  it('give a mirrored limb its own timing but the same wave along it', () => {
    const rng = createRng(6);
    const seed = withRhythm(createWalkSeed(rng, 0, 'monopod'), 'linked', rng);
    const offsets = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const editor = DirectGraphEditor.fromClone(asDirectGraph(seed), { rng: createRng(i), taskId: 'walk' });
      expect(editor.mirrorLimb()).toBe(true);
      const [a, b] = editor.data.nodes[editor.data.rootId]!.children.map((e) => editor.data.nodes[e.childNodeId]!);
      const delay = (n: typeof a) => linkedDrive(n!)!.delay!;
      offsets.add(Math.round(apart(delay(a), delay(b)) * 100));
      const shin = (n: typeof a) => editor.data.nodes[n!.children[0]!.childNodeId]!;
      expect(delay(shin(b))).toBe(delay(shin(a)));
    }
    expect([...offsets].sort()).toEqual([0, 314]);
  });

  it('carry the wave on when a chain grows', () => {
    const rng = createRng(6);
    const data = asDirectGraph(withRhythm(createWalkSeed(rng, 0, 'snake'), 'linked', rng));
    const known = new Set(Object.keys(data.nodes));
    const delay = linkedDrive(data.nodes[new DirectGraphEditor(data, { rng }).leafNodeIds()[0]!]!)!.delay;
    expect(new DirectGraphEditor(data, { rng, taskId: 'walk' }).extendLimb()).toBe(true);
    const grown = Object.values(data.nodes).find((n) => !known.has(n.id))!;
    expect(linkedDrive(grown)!.delay).toBe(delay);
  });

  it('mutate the whole body and single joints, never the body itself', () => {
    const g = seeded(7);
    let whole = 0;
    let single = 0;
    for (let i = 0; i < 60; i++) {
      const child = structuredClone(g);
      mutateRhythm(asDirectGraph(child), createRng(i), 1);
      expect(sameBody(g, child)).toBe(true);
      const drives = (x: Genotype) => Object.values(asDirectGraph(x).nodes).map((n) => JSON.stringify(n.neurons));
      const before = drives(g);
      const changed = drives(child).filter((d, j) => d !== before[j]).length;
      if (changed === 1) single += 1;
      if (changed > 1 || asDirectGraph(child).rhythm!.frequency !== asDirectGraph(g).rhythm!.frequency) whole += 1;
    }
    expect(whole).toBeGreaterThan(15);
    expect(single).toBeGreaterThan(5);
  });
});

describe('practice with a linked rhythm', () => {
  const scored = (f: (d: DirectGraphData) => number) => async (g: Genotype): Promise<FitnessResult> => ({
    genotypeId: g.id,
    scalarFitness: f(asDirectGraph(g)),
  });

  it('can tune the beat, the delays and the senses on an unchanged body', async () => {
    const born = seeded(8);
    const sum = (d: DirectGraphData, f: (n: NonNullable<ReturnType<typeof linkedDrive>>) => number) =>
      Object.values(d.nodes).reduce((s, n) => s + (linkedDrive(n) ? f(linkedDrive(n)!) : 0), 0);
    const goals: Array<(d: DirectGraphData) => number> = [
      (d) => d.rhythm!.frequency,
      (d) => sum(d, (n) => Math.cos(n.delay!)),
      (d) => sum(d, (n) => n.touchPhase!),
      (d) => sum(d, (n) => n.pitchOffset!),
    ];
    for (const goal of goals) {
      const { genotype, fitness } = await learnController(born, 40, scored(goal));
      expect(fitness.scalarFitness).toBeGreaterThan(goal(asDirectGraph(born)));
      expect(sameBody(born, genotype)).toBe(true);
    }
  });
});

describe('AI edits to a linked rhythm', () => {
  it('round-trip, keep the senses, and pull stray oscillators onto the beat', () => {
    const g = seeded(9);
    const data = asDirectGraph(g);
    const edit = serializeGenotypeForLLM(g) as { frequency: number; nodes: Array<{ id: string; neurons: unknown[] }> };
    const same = applyLLMEdit(g, parseGenotypeEdit({ ...edit, reasoning: '' }), ctx(1));
    expect(asDirectGraph(same)).toEqual(data);

    edit.frequency = 1.1;
    edit.nodes.find((n) => n.id !== data.rootId)!.neurons = [
      { kind: 'oscillator', frequency: 1, phase: 1, amplitude: 0.5 },
      { kind: 'motor', weight: 1 },
    ];
    const child = asDirectGraph(applyLLMEdit(g, parseGenotypeEdit({ ...edit, reasoning: '' }), ctx(1)));
    expect(child.rhythm!.frequency).toBe(1.1);
    expectLinked(child);
  });

  it('are explained only for creatures that have one', () => {
    expect(buildMutationPrompt(seeded(9), ctx(1))).toMatch(/one beat[\s\S]*touchPhase/);
    expect(buildMutationPrompt(seeded(9, 'linked'), ctx(1))).not.toMatch(/Senses/);
    expect(buildMutationPrompt(seeded(9, 'separate'), ctx(1))).not.toMatch(/one beat/);
  });
});

describe('evolution with a linked rhythm', () => {
  const config: RunConfig = {
    taskId: 'walk',
    encoding: 'direct-graph',
    populationSize: 8,
    generations: 3,
    seed: 3,
    mutation: 'random',
    crossover: 'subtree',
    selection: 'tournament',
    algorithm: 'generational',
    learningTries: 2,
    rhythm: 'sensing',
  };

  it('gives the same result on worker threads, in one thread, and after a resume', async () => {
    const serial = await runEvolution({ ...config, evaluator: inProcessEvaluator });
    for (const { genotype } of serial.finalPopulation) expectLinked(asDirectGraph(genotype));

    const pool = createNodeEvaluator(3);
    const parallel = await runEvolution({ ...config, evaluator: pool }).finally(() => pool.dispose());
    expect(parallel.finalPopulation).toEqual(serial.finalPopulation);

    let saved: EvolutionResumeState | undefined;
    await runEvolution({ ...config, onCheckpoint: (s) => void (saved ??= structuredClone(s)) });
    const resumed = await runEvolution({ ...config, resumeFrom: saved });
    expect(resumed.finalPopulation).toEqual(serial.finalPopulation);
  }, 60_000);
});
