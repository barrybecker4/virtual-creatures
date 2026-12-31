import { describe, expect, it } from 'vitest';
import {
  createSeedDirectGraph,
  createSeedSwimmer,
  createSeedTailSwimmer,
} from '../encodings/directGraph.js';
import { decode } from '../encodings/decode.js';
import { evaluateGenotype, initRapier, simulate } from '../simulation/simulate.js';
import { getTask } from '../simulation/tasks.js';
import { createRng } from '../util/rng.js';

describe('rapier simulation', () => {
  it('evaluates a seed creature with finite fitness', async () => {
    await initRapier();
    const g = createSeedDirectGraph(createRng(42));
    const result = await evaluateGenotype(g, 'walk', { maxSteps: 120 });
    expect(Number.isFinite(result.scalarFitness)).toBe(true);
    expect(result.genotypeId).toBe(g.id);
    expect(result.raw?.distance).toBeTypeOf('number');
  }, 30_000);

  it('records per-part shape and dimensions in replay frames', async () => {
    await initRapier();
    const g = createSeedDirectGraph(createRng(42));
    const result = await evaluateGenotype(g, 'walk', { maxSteps: 30, recordReplay: true });
    expect(result.replay?.length).toBeGreaterThan(0);
    const parts = result.replay![0]!.parts;
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.shape === 'box' || p.shape === 'capsule').toBe(true);
      expect(p.dimensions).toHaveLength(3);
      expect(p.dimensions[0]).toBeGreaterThan(0);
      expect(p.dimensions[1]).toBeGreaterThan(0);
      expect(p.dimensions[2]).toBeGreaterThan(0);
    }
    // Seed biped should not be all identical cubes
    const keys = new Set(parts.map((p) => p.dimensions.join('x')));
    expect(keys.size).toBeGreaterThan(1);
  }, 30_000);

  it('evaluates the swim task without exploding', async () => {
    await initRapier();
    const g = createSeedSwimmer(createRng(9));
    const result = await evaluateGenotype(g, 'swim', { maxSteps: 90 });
    expect(Number.isFinite(result.scalarFitness)).toBe(true);
    expect(result.raw?.distance).toBeTypeOf('number');
  }, 30_000);

  it('lets a tail seed produce net swim displacement', async () => {
    await initRapier();
    const g = createSeedTailSwimmer(createRng(4));
    const result = await evaluateGenotype(g, 'swim');
    // Unevolved seeds are weak swimmers (tails manage ~10 cm, fins less); the old 0.4 m
    // bar was met by water forces accumulating across steps, not by paddling.
    expect(result.raw?.distance ?? 0).toBeGreaterThan(0.08);
    expect(result.raw?.height ?? 0).toBeGreaterThan(0.2);
  }, 30_000);

  it('reports paddle quality metrics used by the swim scorer', async () => {
    await initRapier();
    const g = createSeedSwimmer(createRng(5));
    const result = await evaluateGenotype(g, 'swim', { maxSteps: 180 });
    expect(result.raw?.meanHingeExcursion).toBeTypeOf('number');
    expect(result.raw?.paddleFactor).toBeTypeOf('number');
    expect((result.raw?.paddleFactor ?? 0) as number).toBeGreaterThan(0.4);
    expect((result.raw?.paddleFactor ?? 0) as number).toBeLessThanOrEqual(1);
  }, 30_000);

  it('keeps the seed walker intact (no explode)', async () => {
    await initRapier();
    const g = createSeedDirectGraph(createRng(42));
    const result = await evaluateGenotype(g, 'walk', { maxSteps: 180 });
    expect(result.raw?.exploded ?? 1).toBe(0);
    expect(Number.isFinite(result.scalarFitness)).toBe(true);
    expect(result.raw?.span ?? 0).toBeGreaterThan(0);
    expect((result.raw?.jointError ?? 1) as number).toBeLessThan(0.35);
  }, 30_000);

  it('reports gait metrics used by the walk scorer', async () => {
    await initRapier();
    const g = createSeedDirectGraph(createRng(42));
    const result = await evaluateGenotype(g, 'walk', { maxSteps: 120 });
    expect(result.raw?.meanUpright).toBeTypeOf('number');
    expect(result.raw?.meanRootAngSpeed).toBeTypeOf('number');
    expect(result.raw?.torsoGroundFraction).toBeTypeOf('number');
    expect(result.raw?.limbContactFraction).toBeTypeOf('number');
    expect(result.raw?.meanHingeExcursion).toBeTypeOf('number');
    expect(result.raw?.limbCount).toBeTypeOf('number');
    expect(result.raw?.contactFlipRate).toBeTypeOf('number');
    expect(result.behaviorDescriptor).toHaveLength(2);
  }, 30_000);

  it('drives hinges so seed limbs articulate (not a rigid glued blob)', async () => {
    await initRapier();
    const g = createSeedDirectGraph(createRng(42));
    const result = await evaluateGenotype(g, 'walk', { maxSteps: 180 });
    // Relative angvel across hinges should be clearly non-trivial. (Feet are loaded from the
    // first step now; the old 0.35 included limbs flailing freely during the starting drop.)
    expect(result.raw?.meanHingeExcursion ?? 0).toBeGreaterThan(0.25);
    expect(result.raw?.limbCount ?? 0).toBeGreaterThanOrEqual(2);
  }, 30_000);

  it('evaluates the climb task with stairs without exploding', async () => {
    await initRapier();
    const g = createSeedDirectGraph(createRng(42));
    const result = await evaluateGenotype(g, 'climb', { maxSteps: 120 });
    expect(Number.isFinite(result.scalarFitness)).toBe(true);
    expect(result.raw?.exploded ?? 1).toBe(0);
    expect(Number.isFinite(result.raw?.distanceToTarget as number)).toBe(true);
    expect(result.raw?.distanceToTarget).toBeTypeOf('number');
  }, 30_000);

  it('scores nearly identical swimmers nearly identically (water forces do not accumulate)', async () => {
    await initRapier();
    const task = getTask('swim');
    const swimDistance = async (seed: number, jitterSeed?: number) => {
      const phenotype = decode(createSeedTailSwimmer(createRng(seed)));
      if (jitterSeed !== undefined) {
        const rng = createRng(jitterSeed);
        for (const part of phenotype.bodyPlan.parts) {
          part.dimensions = part.dimensions.map((d) => d * (1 + (rng() * 2 - 1) * 0.001)) as [
            number,
            number,
            number,
          ];
        }
      }
      const result = await simulate({ phenotype, task, genotypeId: 'jitter' });
      return result.raw!.distance!;
    };
    // Accumulated forces made these 0.1% dimension changes move the result by metres
    for (const seed of [1, 2, 4]) {
      const base = await swimDistance(seed);
      for (const jitterSeed of [1, 2, 3]) {
        expect(Math.abs((await swimDistance(seed, jitterSeed)) - base)).toBeLessThan(0.02);
      }
    }
  }, 30_000);
});
