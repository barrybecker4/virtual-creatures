import { describe, expect, it } from 'vitest';
import { createSeedCppn } from '../encodings/cppn.js';
import { decode } from '../encodings/decode.js';
import { createSeedDirectGraph } from '../encodings/directGraph.js';
import { asDevelopmental } from '../encodings/developmental/genome.js';
import { createSeedDevelopmental, LAND_PLANS, WATER_PLANS } from '../encodings/developmental/seeds.js';
import { crossoverDevelopmental, mutateDevelopmental } from '../encodings/developmental/vary.js';
import { asNewborn, bodyAge } from '../evolution/bodyAge.js';
import { learnController } from '../evolution/learning.js';
import { rotateVec } from '../kinematics/bodyKinematics.js';
import { runEvolution } from '../evolution/runner.js';
import { applyHumanRatings } from '../operators/humanFitness.js';
import { evaluateGenotype } from '../simulation/simulate.js';
import type { EvolutionContext, Genotype } from '../types.js';
import { createRng } from '../util/rng.js';
import { crossLooks, lookOf, mutateLook, randomLook, type LookGenes } from './look.js';
import { buildSkin, type BoundMesh, type Skin } from './skin.js';

const PLANS = [...new Set([...LAND_PLANS, ...WATER_PLANS])];
const context = (rng: () => number): EvolutionContext => ({
  runId: 't',
  generation: 0,
  populationHistory: [],
  taskDescription: '',
  rng,
});
const skinOf = (g: Genotype) => buildSkin(decode(g), lookOf(g));

function expectSound(mesh: BoundMesh, bones: number): void {
  const vertices = mesh.positions.length / 3;
  for (const data of [mesh.positions, mesh.normals, mesh.skinWeight]) expect(data.every(Number.isFinite)).toBe(true);
  expect(mesh.index.every((i) => i < vertices)).toBe(true);
  expect(mesh.skinIndex.every((b) => b < bones)).toBe(true);
  let worst = 0;
  for (let v = 0; v < vertices; v++) {
    const w = mesh.skinWeight.subarray(v * 4, v * 4 + 4);
    worst = Math.max(worst, Math.abs(1 - w.reduce((a, b) => a + b, 0)), -Math.min(...w));
  }
  expect(worst).toBeLessThan(1e-4);
}

/** Number of separate surfaces, and of edges that do not join two faces. */
function topology({ flesh }: Skin): { pieces: number; open: number } {
  const parent = Array.from({ length: flesh.positions.length / 3 }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const edges = new Map<number, number>();
  for (let t = 0; t < flesh.index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = flesh.index[t + e]!;
      const b = flesh.index[t + ((e + 1) % 3)]!;
      parent[find(a)] = find(b);
      const key = Math.min(a, b) * parent.length + Math.max(a, b);
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  return {
    pieces: new Set(parent.map((_, i) => find(i))).size,
    open: [...edges.values()].filter((n) => n % 2 === 1).length,
  };
}

describe('skin', () => {
  it.each(PLANS)('covers a %s in one closed surface', (plan) => {
    const skin = skinOf(createSeedDevelopmental(createRng(3), 0, 'walk', 'linked', plan));
    expect(topology(skin)).toEqual({ pieces: 1, open: 0 });
    for (const mesh of [skin.flesh, skin.membranes, skin.claws]) expectSound(mesh, skin.bones.length);
  });

  it('is the same every time for the same genome', () => {
    const g = createSeedDevelopmental(createRng(5), 0, 'swim');
    expect(skinOf(structuredClone(g))).toEqual(skinOf(g));
  });

  it('stays sound over many mutations and crossings', () => {
    const rng = createRng(11);
    const ctx = context(rng);
    let pool = Array.from({ length: 6 }, (_, i) => createSeedDevelopmental(rng, 0, i % 2 ? 'walk' : 'swim'));
    for (let round = 0; round < 6; round++) {
      pool = pool.map((g, i) =>
        mutateDevelopmental(round % 3 === 2 ? crossoverDevelopmental(g, pool[(i + 1) % pool.length]!, ctx) : g, ctx, 1.5),
      );
      for (const g of pool) {
        const skin = skinOf(g);
        expect(topology(skin).open).toBe(0);
        expect(topology(skin).pieces).toBe(1);
        for (const mesh of [skin.flesh, skin.membranes, skin.claws]) expectSound(mesh, skin.bones.length);
      }
    }
  }, 60_000);

  it('stays close to the shapes the physics uses', () => {
    const g = createSeedDevelopmental(createRng(3), 0, 'walk', 'linked', 'crawler');
    const body = decode(g);
    const { flesh } = buildSkin(body, { ...lookOf(g), eyePairs: 0 });
    const lowest = (ys: number[]) => Math.min(...ys);
    const feet = body.bodyPlan.parts.map((p) => {
      const r = p.dimensions[0] / 2;
      const upright = Math.abs(rotateVec(p.rotation, [0, 1, 0])[1]);
      return p.position[1] - upright * (p.dimensions[1] / 2 - r) - r;
    });
    const skinLow = lowest(Array.from(flesh.positions).filter((_, i) => i % 3 === 1));
    expect(Math.abs(skinLow - lowest(feet))).toBeLessThan(0.015);
  });

  it('matches left and right, and keeps eyes in pairs', () => {
    const g = createSeedDevelopmental(createRng(8), 0, 'walk', 'linked', 'quadruped');
    const skin = buildSkin(decode(g), { ...lookOf(g), eyePairs: 2 });
    expect(skin.eyes.length % 2).toBe(0);
    const reach = (side: number) => {
      let most = 0;
      for (let i = 2; i < skin.flesh.positions.length; i += 3) most = Math.max(most, side * skin.flesh.positions[i]!);
      return most;
    };
    expect(reach(1)).toBeCloseTo(reach(-1), 2);
  });

  it('also dresses creatures of the older encodings', () => {
    for (const g of [
      createSeedDirectGraph(createRng(2), 0, 'walker'),
      createSeedDirectGraph(createRng(2), 0, 'swimmer'),
      createSeedCppn(createRng(2), 0),
    ]) {
      const skin = skinOf(g);
      expect(skin.flesh.index.length).toBeGreaterThan(0);
      expectSound(skin.flesh, skin.bones.length);
    }
  });
});

describe('looks', () => {
  const difference = (a: LookGenes, b: LookGenes) => {
    const turn = Math.abs(a.hue - b.hue);
    return Math.min(turn, 1 - turn) + Math.abs(a.light - b.light) + Math.abs(a.patternScale - b.patternScale);
  };

  it('are inherited with small changes', () => {
    let near = 0;
    let far = 0;
    for (let i = 0; i < 200; i++) {
      const parent = randomLook(`p${i}`);
      near += difference(parent, mutateLook(parent, `c${i}`));
      far += difference(parent, randomLook(`q${i}`));
    }
    expect(near).toBeLessThan(far / 5);
    expect(near).toBeGreaterThan(0);
  });

  it('stay in range however long they mutate', () => {
    let look = randomLook('start');
    for (let i = 0; i < 2000; i++) look = mutateLook(look, `m${i}`);
    for (const v of Object.values(look)) {
      if (typeof v !== 'number') continue;
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(3);
    }
  });

  it('cross by whole blocks', () => {
    const [a, b] = [randomLook('a'), randomLook('b')];
    const fromB = Array.from({ length: 100 }, (_, i) => crossLooks(a, b, `x${i}`)).filter(
      (c) => Math.abs(c.hue - b.hue) < 0.1 && Math.abs(c.chroma - b.chroma) < 0.25,
    );
    expect(fromB.length).toBeGreaterThan(10);
    expect(fromB.length).toBeLessThan(70);
  });

  it('do not change the score, and keep the body its age', async () => {
    const parent = createSeedDevelopmental(createRng(4), 0, 'walk');
    const repainted = structuredClone(parent);
    asDevelopmental(repainted).look = randomLook('another');
    const scores = await Promise.all([parent, repainted].map((g) => evaluateGenotype(g, 'walk')));
    expect(scores[1]!.scalarFitness).toBe(scores[0]!.scalarFitness);
    const older = { ...parent, metadata: { ...parent.metadata, bodyAge: 4 } };
    expect(bodyAge(asNewborn(repainted, older))).toBe(5);
  });

  it('are untouched by practice', async () => {
    const g = createSeedDevelopmental(createRng(4), 0, 'walk');
    const learned = await learnController(g, 3, (x) => evaluateGenotype(x, 'walk'));
    expect(asDevelopmental(learned.genotype).look).toEqual(asDevelopmental(g).look);
  });

  it('give creatures saved without one a look that stays the same and is not written back', () => {
    const g = createSeedDevelopmental(createRng(9), 0, 'walk');
    delete asDevelopmental(g).look;
    const before = JSON.stringify(g);
    expect(lookOf(g)).toEqual(lookOf({ ...structuredClone(g), id: 'carried over' }));
    expect(JSON.stringify(g)).toBe(before);
    expect(skinOf(g).flesh.index.length).toBeGreaterThan(0);
    // and its children take after it
    const child = mutateDevelopmental(g, context(createRng(1)), 1);
    expect(difference(lookOf(child), lookOf(g))).toBeLessThan(0.5);
  });

  it('can be bred for with star ratings', async () => {
    const isBlue = (g: Genotype) => Math.abs(lookOf(g).hue - 0.68) < 0.17;
    const share = async (rate: boolean) => {
      const { finalPopulation } = await runEvolution({
        seed: 6,
        taskId: 'walk',
        encoding: 'developmental',
        populationSize: 16,
        generations: 5,
        mutation: 'random',
        crossover: 'subtree',
        selection: 'tournament',
        algorithm: 'generational',
        interactive: true,
        onAwaitHuman: async ({ population }) => ({
          ratings: Object.fromEntries(population.map((p) => [p.genotype.id, rate && isBlue(p.genotype) ? 5 : 0])),
          blend: 1,
        }),
      });
      return finalPopulation.filter((p) => isBlue(p.genotype)).length / finalPopulation.length;
    };
    expect(await share(true)).toBeGreaterThan(await share(false));
  }, 60_000);
});
