import { describe, expect, it } from 'vitest';
import { asDirectGraph, createSeedQuadruped } from '../encodings/directGraph.js';
import type { Genotype, ScoredGenotype } from '../types.js';
import { createRng } from '../util/rng.js';
import { asNewborn, bodyAge, sameBody, selectSurvivors } from './bodyAge.js';

const aged = (g: Genotype, age: number): Genotype => ({ ...g, metadata: { ...g.metadata, bodyAge: age } });

const scored = (id: string, fitness: number, age: number): ScoredGenotype => ({
  genotype: aged({ ...createSeedQuadruped(createRng(1)), id }, age),
  fitness: { genotypeId: id, scalarFitness: fitness },
});

describe('body age', () => {
  const parent = aged(createSeedQuadruped(createRng(1)), 4);
  const limb = (g: Genotype) => Object.values(asDirectGraph(g).nodes).find((n) => n.neurons.length > 0)!;

  it('grows when only the controller changed', () => {
    const child = structuredClone(parent);
    limb(child).neurons[0]!.phase = 1.234;
    expect(sameBody(child, parent)).toBe(true);
    expect(bodyAge(asNewborn(child, parent))).toBe(5);
  });

  it('starts over when the body changed', () => {
    for (const change of [
      (g: Genotype) => void (limb(g).dimensions[0] += 0.01),
      (g: Genotype) => void (limb(g).joint.limits[1] += 0.1),
      (g: Genotype) => void asDirectGraph(g).nodes[asDirectGraph(g).rootId]!.children.pop(),
    ]) {
      const child = structuredClone(parent);
      change(child);
      expect(bodyAge(asNewborn(child, parent))).toBe(0);
    }
  });

  it("does not pass on marks that describe the parent, which would cost the child its practice", () => {
    const child = structuredClone(parent);
    child.metadata = { ...child.metadata, elitePreserved: true, learning: {} };
    const born = asNewborn(child, parent);
    expect(born.metadata).not.toHaveProperty('elitePreserved');
    expect(born.metadata).not.toHaveProperty('learning');
  });
});

describe('selectSurvivors', () => {
  const ids = (s: ScoredGenotype[]) => s.map((x) => x.genotype.id);

  it('keeps the fittest, and new bodies that are the best of their age', () => {
    const population = [
      scored('old-best', 9, 12),
      scored('old-second', 8, 12),
      scored('young', 3, 1),
      scored('newborn', 1, 0),
      scored('newborn-weak', 0.5, 0),
    ];
    expect(ids(selectSurvivors(population, 3))).toEqual(['old-best', 'young', 'newborn']);
    expect(ids(selectSurvivors(population, 4))).toEqual(['old-best', 'young', 'newborn', 'old-second']);
    expect(ids(selectSurvivors(population, 1))).toEqual(['old-best']);
  });

  it('lets a fitter newcomer displace an older creature', () => {
    expect(ids(selectSurvivors([scored('old', 2, 9), scored('new', 3, 0)], 1))).toEqual(['new']);
  });
});
