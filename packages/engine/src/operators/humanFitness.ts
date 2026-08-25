import type { ScoredGenotype } from '../types.js';

/** User ratings are 0–5. Missing keys are treated as 0 (not picked). */
export type HumanRatings = Record<string, number>;

/**
 * Blend automatic scalar fitness with Picbreeder-style human ratings.
 * `blend` 0 = ignore ratings, 1 = selection driven by ratings (scaled to the
 * generation's max auto fitness so the two signals are comparable).
 */
export function applyHumanRatings(
  population: ScoredGenotype[],
  ratings: HumanRatings,
  blend: number,
): ScoredGenotype[] {
  const w = Math.max(0, Math.min(1, blend));
  const rated = Object.values(ratings).some((r) => r > 0);
  if (w === 0 || !rated || population.length === 0) {
    return population.map((p) => ({
      ...p,
      fitness: {
        ...p.fitness,
        raw: { ...p.fitness.raw, autoFitness: p.fitness.scalarFitness, humanRating: ratings[p.genotype.id] ?? 0 },
      },
    }));
  }

  const maxAuto = Math.max(...population.map((p) => p.fitness.scalarFitness), 1e-6);

  return population.map((p) => {
    const auto = p.fitness.scalarFitness;
    const stars = Math.max(0, Math.min(5, ratings[p.genotype.id] ?? 0));
    const human = (stars / 5) * maxAuto;
    const blended = (1 - w) * auto + w * human;
    return {
      ...p,
      fitness: {
        ...p.fitness,
        scalarFitness: blended,
        raw: {
          ...p.fitness.raw,
          autoFitness: auto,
          humanRating: stars,
          blended,
        },
      },
      genotype: {
        ...p.genotype,
        metadata: { ...p.genotype.metadata, humanRating: stars },
      },
    };
  });
}
