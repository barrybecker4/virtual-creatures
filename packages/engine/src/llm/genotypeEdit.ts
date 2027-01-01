import type { LLMGenotypeEdit } from '@vc/shared';
import { parseGenotypeEdit } from '@vc/shared';
import {
  asDirectGraph,
  cloneDirectGraphData,
  DirectGraphEditor,
} from '../encodings/directGraph.js';
import type { EvolutionContext, Genotype } from '../types.js';
import { uuid } from '../util/rng.js';
import { withoutLlmNotes } from './notes.js';

/** Apply a validated LLM edit to a direct-graph parent genotype. */
export function applyLLMEdit(
  parent: Genotype,
  edit: LLMGenotypeEdit,
  ctx: EvolutionContext,
): Genotype {
  if (parent.encoding !== 'direct-graph') {
    throw new Error('Whole-body LLM edits need a direct-graph body');
  }

  const base = cloneDirectGraphData(asDirectGraph(parent));
  const data = DirectGraphEditor.rebuildFromLLM(base, edit.nodes, edit.rootId, ctx.taskId, edit.frequency);
  if (JSON.stringify(data) === JSON.stringify(asDirectGraph(parent))) throw new Error('The edit changed nothing');

  return {
    id: uuid(ctx.rng),
    encoding: 'direct-graph',
    data,
    parentIds: [parent.id],
    generation: ctx.generation + 1,
    metadata: {
      ...withoutLlmNotes(parent.metadata),
      llmReasoning: edit.reasoning,
      llmChanges: [edit.reasoning.slice(0, 160)],
      mutationOp: 'llm-guided',
    },
  };
}

/** Normalize raw LLM output, validate, and apply to the parent genotype. */
export function normalizeAndApplyEdit(
  parent: Genotype,
  rawEdit: unknown,
  ctx: EvolutionContext,
): Genotype {
  return applyLLMEdit(parent, parseGenotypeEdit(rawEdit), ctx);
}
