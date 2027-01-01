import { asDevelopmental, bodyGenes } from '../encodings/developmental/genome.js';
import type { DirectGraphData, Genotype, ScoredGenotype } from '../types.js';

/**
 * Generations since a creature's body last changed. A new body needs time to learn to use its
 * limbs, so it is compared with others of similar age rather than with long-practised ones
 * (Cheney et al. 2018, "Scalable co-optimization of morphology and control").
 */
export function bodyAge(genotype: Genotype): number {
  const age = genotype.metadata?.bodyAge;
  return typeof age === 'number' ? age : 0;
}

/** Everything that shapes the body; the neurons that drive it are left out. */
function bodyOf(genotype: Genotype): string {
  if (genotype.encoding === 'developmental') return JSON.stringify(bodyGenes(asDevelopmental(genotype)));
  // A CPPN grows body and controller from one network, so any change to it is a body change
  if (genotype.encoding !== 'direct-graph') return JSON.stringify(genotype.data);
  const data = genotype.data as DirectGraphData;
  const nodes = Object.values(data.nodes).map(({ neurons: _, ...body }) => body);
  return JSON.stringify([data.rootId, nodes.sort((a, b) => (a.id < b.id ? -1 : 1))]);
}

export function sameBody(a: Genotype, b: Genotype): boolean {
  return a.encoding === b.encoding && bodyOf(a) === bodyOf(b);
}

/**
 * Finish a bred child: drop marks that described its parent, and stamp its body age, one
 * older than the parent's if that body came through intact and otherwise new.
 */
export function asNewborn(child: Genotype, parent: Genotype): Genotype {
  const { elitePreserved: _e, learning: _l, scoreToBeat: _s, ...metadata } = child.metadata ?? {};
  return {
    ...child,
    metadata: { ...metadata, bodyAge: sameBody(child, parent) ? bodyAge(parent) + 1 : 0 },
  };
}

/**
 * Choose who lives on: a creature is displaced only by one at least as fit and no older.
 * The fittest is always kept. Best trade-offs first, then by fitness within each tier.
 */
export function selectSurvivors(population: ScoredGenotype[], count: number): ScoredGenotype[] {
  const sorted = [...population].sort(
    (a, b) =>
      b.fitness.scalarFitness - a.fitness.scalarFitness || bodyAge(a.genotype) - bodyAge(b.genotype),
  );
  const survivors: ScoredGenotype[] = [];
  let remaining = sorted;
  while (survivors.length < count && remaining.length > 0) {
    const dominated: ScoredGenotype[] = [];
    let youngest = Infinity;
    for (const s of remaining) {
      const age = bodyAge(s.genotype);
      // In fitness order, everyone already seen is at least as fit
      if (age < youngest) {
        youngest = age;
        survivors.push(s);
      } else {
        dominated.push(s);
      }
    }
    remaining = dominated;
  }
  return survivors.slice(0, count);
}
