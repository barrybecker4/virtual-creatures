import { describe, expect, it } from 'vitest';
import { createNodeEvaluator } from '../../cli/nodeEvaluator.js';
import { bodyAge, sameBody } from '../../evolution/bodyAge.js';
import { learnController } from '../../evolution/learning.js';
import { runEvolution, seedPopulation, type EvolutionResumeState, type RunConfig } from '../../evolution/runner.js';
import { addVec3, rotateVec, subVec3, worldToLocal, type Vec3 } from '../../kinematics/bodyKinematics.js';
import { RandomMutation } from '../../operators/randomMutation.js';
import { SubtreeCrossover } from '../../operators/subtreeCrossover.js';
import { evaluateGenotype, simulate } from '../../simulation/simulate.js';
import { getTask } from '../../simulation/tasks.js';
import type { EvolutionContext, Genotype, RigidPart } from '../../types.js';
import { createRng } from '../../util/rng.js';
import { decode } from '../decode.js';
import { describeRhythm } from '../describeRhythm.js';
import { describeBody } from './describe.js';
import { asDevelopmental, withoutPushOff } from './genome.js';
import { MAX_PARTS, partOverlap } from './grow.js';
import { createSeedDevelopmental, LAND_PLANS, WATER_PLANS, type BodyPlanName } from './seeds.js';

const PLANS: BodyPlanName[] = [...new Set([...LAND_PLANS, ...WATER_PLANS])];
const seed = (plan?: BodyPlanName, s = 1, task = 'walk') =>
  createSeedDevelopmental(createRng(s), 0, task, 'linked', plan);
const partsOf = (g: Genotype) => decode(g).bodyPlan.parts;
const context = (rng: () => number, generation = 0, taskId = 'walk'): EvolutionContext => ({
  runId: 'test',
  generation,
  populationHistory: [],
  taskDescription: '',
  taskId,
  encoding: 'developmental',
  rng,
});

/** How far a point lies outside a part. */
function gap(part: RigidPart, point: Vec3): number {
  const [x, y, z] = worldToLocal(part.rotation, subVec3(point, part.position)).map(Math.abs) as Vec3;
  const [w, h, d] = part.dimensions;
  if (part.shape === 'box') return Math.max(x - w / 2, y - h / 2, z - d / 2);
  const r = w / 2;
  return Math.hypot(x, Math.max(0, y - Math.max(0.05, h / 2 - r)), z) - r;
}

function expectSound(g: Genotype): void {
  const parts = partsOf(g);
  const byId = new Map(parts.map((p) => [p.id, p]));
  expect(parts.length).toBeLessThanOrEqual(MAX_PARTS);
  expect(byId.size).toBe(parts.length);
  parts.forEach((p, i) => {
    for (const n of [...p.position, ...p.rotation, ...p.dimensions]) expect(Number.isFinite(n)).toBe(true);
    expect(Math.hypot(...p.rotation)).toBeCloseTo(1, 6);
    if (p.joint) {
      const parent = byId.get(p.parentId!)!;
      expect(parts.indexOf(parent)).toBeLessThan(i);
      expect(Math.max(gap(p, p.joint.anchor), gap(parent, p.joint.anchor))).toBeLessThan(0.02);
      expect(Math.abs(p.joint.axis[1])).toBeLessThan(1e-9); // bends, never twists
    }
    for (const q of parts.slice(0, i)) {
      if (p.parentId !== q.id && q.parentId !== p.id) expect(partOverlap(p, q)).toBeLessThan(0.01);
    }
  });
}

/** Every limb part has a partner reflected left to right, hinge included. */
function expectMirrored(parts: RigidPart[]): void {
  for (const p of parts.filter((q) => q.anatomy!.side === 1)) {
    const partner = parts.find((q) => q.id === p.id.replace('.0.', '.1.'))!;
    expect(partner.anatomy!.side).toBe(-1);
    const flip = ([x, y, z]: Vec3): Vec3 => [x, y, -z];
    const tip = (q: RigidPart) => addVec3(q.position, rotateVec(q.rotation, [0, -q.dimensions[1] / 2, 0]));
    const hinge = (q: RigidPart) => rotateVec(q.rotation, q.joint!.axis);
    const [ax, ay, az] = hinge(p);
    const close = (a: Vec3, b: Vec3) => expect(Math.hypot(...subVec3(a, b))).toBeLessThan(1e-6);
    close(partner.position, flip(p.position));
    close(tip(partner), flip(tip(p)));
    close(hinge(partner), [-ax, -ay, az]); // a mirrored rotation turns the other way
  }
}

describe('growing a body', () => {
  it.each(PLANS)('grows a sound %s, the same every time', (plan) => {
    for (let s = 1; s <= 6; s++) {
      expectSound(seed(plan, s));
      expect(partsOf(seed(plan, s))).toEqual(partsOf(seed(plan, s)));
      expectMirrored(partsOf(seed(plan, s)));
    }
  });

  it('spaces the arms of a radial body evenly', () => {
    const g = seed('starfish', 2);
    const arms = partsOf(g).filter((p) => p.anatomy!.limb === 0 && p.anatomy!.segment === 0);
    expect(arms).toHaveLength(asDevelopmental(g).plan.arms);
    const centre = partsOf(g)[0]!.position;
    const angles = arms.map((a) => Math.atan2(a.position[2] - centre[2], a.position[0] - centre[0]));
    angles.sort((a, b) => a - b);
    for (let i = 1; i < angles.length; i++) {
      expect(angles[i]! - angles[i - 1]!).toBeCloseTo((2 * Math.PI) / arms.length, 5);
    }
  });

  it('changes every limb of a type through one gene, and nothing else', () => {
    const g = seed('centipede', 3);
    const longer = structuredClone(g);
    asDevelopmental(longer).limbs[0]!.length *= 1.2;
    const before = partsOf(g);
    const after = partsOf(longer);
    const limbs = before.filter((p) => p.anatomy!.limb === 0);
    expect(limbs.length).toBeGreaterThanOrEqual(6);
    for (const p of before) {
      const q = after.find((o) => o.id === p.id)!;
      if (p.anatomy!.limb === 0) expect(q.dimensions[1]).toBeGreaterThan(p.dimensions[1]);
      else expect(q).toEqual(p);
    }
  });

  it('sheds detail evenly when a body outgrows the limit on parts', () => {
    const g = seed('centipede', 1);
    const data = asDevelopmental(g);
    data.spine.segments = 8;
    Object.assign(data.limbs[0]!, { from: 0, to: 1, every: 1, segments: 4, tip: 'claw', branches: 3 });
    expectSound(g);
    expectMirrored(partsOf(g));
    const sides = partsOf(g).map((p) => p.anatomy!.side);
    expect(sides.filter((s) => s === 1).length).toBe(sides.filter((s) => s === -1).length);
    expect(sides.filter((s) => s === 1).length).toBeGreaterThanOrEqual(8);
  });

  it('starts in its grown pose and stays together with the motors idle', async () => {
    for (const plan of PLANS) {
      const g = seed(plan, 2, 'swim');
      const phenotype = decode(g);
      for (const j of phenotype.controller.joints) j.neurons.length = 0;
      const result = await simulate({ phenotype, task: getTask('swim'), genotypeId: g.id, maxSteps: 5, recordReplay: true, replayStride: 1 });
      expect(result.raw!.jointError).toBeLessThan(0.005);
      const last = result.replay!.at(-1)!;
      expect(last.parts[0]!.anatomy).toEqual(phenotype.bodyPlan.parts[0]!.anatomy);
      phenotype.bodyPlan.parts.forEach((p, i) => {
        const along = (q: RigidPart['rotation']) => rotateVec(q, [0, 1, 0]);
        expect(Math.hypot(...subVec3(along(p.rotation), along(last.parts[i]!.rotation)))).toBeLessThan(0.1);
      });
    }
  });

  it('describes what grew', () => {
    expect(describeBody(seed('starfish', 2))).toMatch(/^Round body, a ring of \d/);
    expect(describeBody(seed('centipede', 3))).toMatch(/^\d-segment spine, \d pairs of limbs/);
    expect(describeRhythm(seed('centipede', 3))).toMatch(/beats per second/);
  });
});

describe('varying a genome', () => {
  it('always yields sound bodies through long lines of mutation and crossover', async () => {
    const mutation = new RandomMutation();
    const crossover = new SubtreeCrossover();
    for (let s = 1; s <= 25; s++) {
      const rng = createRng(s);
      const task = s % 2 ? 'walk' : 'swim';
      let g = createSeedDevelopmental(rng, 0, task);
      for (let generation = 0; generation < 20; generation++) {
        const ctx = context(rng, generation, task);
        if (rng() < 0.4) g = await crossover.crossover(g, createSeedDevelopmental(rng, 0, task), ctx);
        g = await mutation.mutate(g, ctx);
        expectSound(g);
      }
      expectMirrored(partsOf(g));
      expect(JSON.parse(JSON.stringify(g))).toEqual(g); // survives being saved
    }
  }, 60_000);

  it('leaves its parents alone and counts age only while the body lasts', async () => {
    const rng = createRng(5);
    const a = seed('crab', 1);
    const b = seed('crawler', 2);
    const copies = structuredClone([a, b]);
    const mutation = new RandomMutation();
    const kinds = new Map<unknown, Set<boolean>>();
    for (let i = 0; i < 60; i++) {
      const child = await mutation.mutate(a, context(rng));
      const op = child.metadata!.mutationOp;
      kinds.set(op, (kinds.get(op) ?? new Set()).add(sameBody(a, child)));
      await new SubtreeCrossover().crossover(a, b, context(rng));
    }
    expect([a, b]).toEqual(copies);
    expect([...kinds.get('movement')!]).toEqual([true]);
    expect([...kinds.get('plan')!]).toEqual([false]);
  });
});

describe('evolving grown bodies', () => {
  const config: RunConfig = {
    taskId: 'walk',
    encoding: 'developmental',
    populationSize: 6,
    generations: 4,
    seed: 3,
    mutation: 'random',
    crossover: 'subtree',
    selection: 'tournament',
    algorithm: 'generational',
    learningTries: 2,
    rhythm: 'linked',
  };

  it('practises without changing the body', async () => {
    const g = seed('eel', 4, 'swim');
    const copy = structuredClone(g);
    const learned = await learnController(g, 6, (x) => evaluateGenotype(x, 'swim', { recordReplay: false }));
    expect(g).toEqual(copy);
    expect(sameBody(g, learned.genotype)).toBe(true);
    expect(partsOf(learned.genotype).map((p) => p.position)).toEqual(partsOf(g).map((p) => p.position));
    const { before, after } = learned.genotype.metadata!.learning as { before: number; after: number };
    expect(after).toBeGreaterThanOrEqual(before);
    expect(after).toBe(learned.fitness.scalarFitness);
  }, 30_000);

  it('gives the same run on one thread, on several, and after a resume', async () => {
    const states: EvolutionResumeState[] = [];
    const serial = await runEvolution({ ...config, onCheckpoint: (s) => void states.push(structuredClone(s)) });
    const evaluator = createNodeEvaluator(3);
    const parallel = await runEvolution({ ...config, evaluator }).finally(() => evaluator.dispose());
    expect(parallel.finalPopulation).toEqual(serial.finalPopulation);
    const resumed = await runEvolution({ ...config, resumeFrom: JSON.parse(JSON.stringify(states[1])) });
    expect(resumed.finalPopulation).toEqual(serial.finalPopulation);
    for (const { genotype } of serial.finalPopulation) expect(genotype.encoding).toBe('developmental');
    expect(Math.max(...serial.finalPopulation.map((p) => bodyAge(p.genotype)))).toBeGreaterThan(0);
  }, 60_000);

  it.each(['novelty', 'map-elites'] as const)('works with %s', async (kind) => {
    const run = await runEvolution({
      ...config,
      generations: 3,
      ...(kind === 'novelty' ? { selection: kind } : { algorithm: kind }),
    });
    expect(run.best.fitness.scalarFitness).toBeGreaterThan(0);
  }, 60_000);
});

describe('jumpers', () => {
  const jumper = (s = 3) => {
    const g = seed('starfish', s, 'jump');
    const { rhythm, limbs } = asDevelopmental(g);
    rhythm.frequency = 2.2;
    for (const l of limbs) l.drive.snap = 1;
    return g;
  };
  const score = async (g: Genotype, task: string) => (await evaluateGenotype(g, task)).scalarFitness;

  it('start out pushing with every limb at once', () => {
    for (let s = 0; s < 20; s++) {
      const { rhythm, limbs } = asDevelopmental(seed(undefined, s, 'jump'));
      expect(rhythm.pushOff).toBe(true);
      expect(new Set(limbs.map((l) => l.drive.phase)).size).toBeLessThanOrEqual(1);
      for (const l of limbs) expect([l.drive.sides, l.drive.along]).toEqual([0, 0]);
      for (const task of ['walk', 'reach', 'climb', 'swim']) {
        expect(asDevelopmental(seed(undefined, s, task)).rhythm.pushOff).toBeUndefined();
      }
    }
  });

  it('use their rhythm for jumping and nothing else', async () => {
    const plain = jumper();
    delete asDevelopmental(plain).rhythm.pushOff;
    expect(await score(jumper(), 'jump')).not.toBe(await score(plain, 'jump'));
    for (const task of ['walk', 'reach', 'climb', 'swim']) expect(await score(jumper(), task)).toBe(await score(plain, task));
  });

  it('become ordinary creatures when they start off a run in another task', async () => {
    const options = { eliteFraction: 1, seedElites: [jumper()] };
    const [walker] = seedPopulation('developmental', 1, createRng(1), 'walk', options);
    expect(asDevelopmental(walker!).rhythm).toEqual({ frequency: 1.6 });
    expect(JSON.stringify(walker!.data)).not.toContain('snap');
    expect(await score(walker!, 'walk')).toBe(await score(jumper(), 'walk'));
    const [kept] = seedPopulation('developmental', 1, createRng(1), 'jump', options);
    expect(asDevelopmental(kept!).rhythm.pushOff).toBe(true);
    expect(withoutPushOff(seed())).toEqual(seed());
  });

  it('pass the push-off genes on and keep them within bounds', async () => {
    const rng = createRng(4);
    const mutation = new RandomMutation();
    let g = seed('starfish', 2, 'jump');
    const snaps = new Set<number>();
    for (let i = 0; i < 150; i++) {
      g = await mutation.mutate(g, context(rng, i, 'jump'));
      if (i % 5 === 0) g = await new SubtreeCrossover().crossover(g, seed(undefined, i, 'jump'), context(rng, i, 'jump'));
      const { rhythm, limbs } = asDevelopmental(g);
      expect(rhythm.pushOff).toBe(true);
      expect(rhythm.frequency).toBeLessThanOrEqual(2.4);
      for (const l of limbs) {
        expect(Math.abs(l.drive.snap ?? 0)).toBeLessThanOrEqual(1.1);
        snaps.add(l.drive.snap ?? 0);
      }
    }
    expect(snaps.size).toBeGreaterThan(5);
  });
});
