import { describe, expect, it } from 'vitest';
import { createSeedSwimmer } from '../encodings/directGraph.js';
import { buildMutationPrompt } from '../llm/prompts.js';
import { createRng } from '../util/rng.js';
import type { EvolutionContext } from '../types.js';

function swimCtx(overrides: Partial<EvolutionContext> = {}): EvolutionContext {
  return {
    runId: 'test',
    generation: 5,
    populationHistory: [],
    taskDescription: 'Maximize COM horizontal displacement while staying submerged',
    taskId: 'swim',
    rng: createRng(2),
    ...overrides,
  };
}

describe('swim mutation prompts', () => {
  it('uses the swim node cap and hydrodynamics hints', () => {
    const g = createSeedSwimmer(createRng(3));
    const prompt = buildMutationPrompt(g, swimCtx({ generation: 3 }));
    expect(prompt).toMatch(/Task id: swim/);
    expect(prompt).toMatch(/At most 16 nodes/);
    expect(prompt).toMatch(/thin paddles|hinge axes|structural/i);
    expect(prompt).not.toMatch(/At most 28 nodes/);
  });

  it('forbids phase-only edits when parent is near population best', () => {
    const g = createSeedSwimmer(createRng(4));
    const nearBest = buildMutationPrompt(
      {
        ...g,
        parentIds: ['champ'],
        metadata: { parentFitness: 15.5, lineageBest: 15.5 },
      },
      swimCtx({
        generation: 12,
        populationHistory: [[{ genotypeId: 'champ', scalarFitness: 15.8 }]],
      }),
    );
    expect(nearBest).toMatch(/do NOT propose phase\/frequency-only/i);
  });
});
