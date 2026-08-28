import { describe, expect, it } from 'vitest';
import { parseGenotypeEdit } from '@vc/shared';
import { createSeedDirectGraph, asDirectGraph } from '../encodings/directGraph.js';
import { normalizeAndApplyEdit } from '../llm/genotypeEdit.js';
import { createRng } from '../util/rng.js';
import type { EvolutionContext } from '../types.js';

function ctx(seed = 1): EvolutionContext {
  return {
    runId: 'test',
    generation: 0,
    populationHistory: [],
    taskDescription: 'walk',
    taskId: 'walk',
    rng: createRng(seed),
  };
}

describe('parseGenotypeEdit', () => {
  it('unwraps nested genotype wrapper before validation', () => {
    const g = createSeedDirectGraph(createRng(1));
    const data = asDirectGraph(g);
    const nodes = Object.values(data.nodes).map((n) => ({
      id: n.id,
      shape: n.shape,
      dimensions: n.dimensions,
      joint: { type: n.joint.type, limits: n.joint.limits as [number, number] },
      children: n.children.map((c) => c.childNodeId),
    }));

    const parsed = parseGenotypeEdit({
      genotype: { nodes, rootId: data.rootId },
      reasoning: 'nested wrapper',
    });
    expect(parsed.rootId).toBe(data.rootId);
    expect(parsed.reasoning).toBe('nested wrapper');
    expect(parsed.nodes.length).toBeGreaterThan(0);
  });
});

describe('normalizeAndApplyEdit', () => {
  it('applies messy LLM output through the shared normalizer', () => {
    const g = createSeedDirectGraph(createRng(2));
    const data = asDirectGraph(g);
    const nodes = Object.values(data.nodes).map((n) => ({
      id: n.id,
      shape: n.shape,
      dimensions: n.dimensions,
      joint: { type: n.joint.type, limits: n.joint.limits },
      children: n.children.map((c) => c.childNodeId),
    }));
    const root = nodes.find((n) => n.id === data.rootId)!;
    root.dimensions = [0.55, 0.65, 0.45];

    const child = normalizeAndApplyEdit(
      g,
      { edit: { nodes, rootId: data.rootId }, reasoning: 'via normalizer' },
      ctx(3),
    );
    expect(child.metadata?.llmReasoning).toBe('via normalizer');
    expect(asDirectGraph(child).nodes[data.rootId]!.dimensions[0]).toBe(0.55);
  });
});
