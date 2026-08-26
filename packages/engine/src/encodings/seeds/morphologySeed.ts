import type { BodyNode, Genotype } from '../../types.js';
import { DirectGraphBuilder } from './builder.js';

export type AssembledGraph = {
  rootId: string;
  nodes: Record<string, BodyNode>;
};

/** One starting morphology. Instantiates a direct-graph genotype. */
export abstract class MorphologySeed {
  abstract readonly template: string;

  abstract assemble(builder: DirectGraphBuilder): AssembledGraph;

  create(rng: () => number, generation = 0): Genotype {
    const builder = new DirectGraphBuilder(rng);
    const { rootId, nodes } = this.assemble(builder);
    return builder.wrap(rootId, nodes, generation, this.template);
  }
}

export interface TaskSeedBank {
  readonly taskId: string;
  create(rng: () => number, generation?: number, kind?: string): Genotype;
}
