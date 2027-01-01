import {
  asDirectGraph,
  DirectGraphEditor,
  listNodeIds,
} from '../encodings/directGraph.js';
import { crossoverDevelopmental } from '../encodings/developmental/vary.js';
import { asCppn } from '../encodings/cppn.js';
import type { CrossoverStrategy, EvolutionContext, Genotype } from '../types.js';
import { pick, uuid } from '../util/rng.js';

function subtreeCrossoverDirect(a: Genotype, b: Genotype, ctx: EvolutionContext): Genotype {
  const editor = DirectGraphEditor.fromClone(asDirectGraph(a), {
    rng: ctx.rng,
    taskId: ctx.taskId,
  });
  const db = asDirectGraph(b);

  const aIds = listNodeIds(editor.data).filter((id) => id !== editor.data.rootId);
  const bIds = listNodeIds(db).filter((id) => id !== db.rootId);
  if (aIds.length === 0 || bIds.length === 0) {
    return {
      id: uuid(ctx.rng),
      encoding: 'direct-graph',
      data: editor.data,
      parentIds: [a.id, b.id],
      generation: ctx.generation + 1,
    };
  }

  const attachPoint = pick(aIds, ctx.rng);
  const donorRoot = pick(bIds, ctx.rng);
  editor.graftSubtree(db, attachPoint, donorRoot);

  return {
    id: uuid(ctx.rng),
    encoding: 'direct-graph',
    data: editor.data,
    parentIds: [a.id, b.id],
    generation: ctx.generation + 1,
  };
}

function crossoverCppn(a: Genotype, b: Genotype, ctx: EvolutionContext): Genotype {
  const da = structuredClone(asCppn(a));
  const db = asCppn(b);
  const bByInnov = new Map(db.connections.map((c) => [c.innovation, c]));
  da.connections = da.connections.map((c) => {
    const other = bByInnov.get(c.innovation);
    if (other && ctx.rng() < 0.5) return structuredClone(other);
    return c;
  });
  for (const c of db.connections) {
    if (![...da.connections].some((x) => x.innovation === c.innovation) && ctx.rng() < 0.2) {
      da.connections.push(structuredClone(c));
      for (const end of [c.from, c.to]) {
        if (!da.nodes.some((n) => n.id === end)) {
          const src = db.nodes.find((n) => n.id === end);
          if (src) da.nodes.push(structuredClone(src));
        }
      }
    }
  }
  if (ctx.rng() < 0.5) da.resolution = db.resolution;

  return {
    id: uuid(ctx.rng),
    encoding: 'cppn',
    data: da,
    parentIds: [a.id, b.id],
    generation: ctx.generation + 1,
  };
}

export class SubtreeCrossover implements CrossoverStrategy {
  readonly name = 'subtree';

  async crossover(a: Genotype, b: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    if (a.encoding !== b.encoding) {
      return {
        ...structuredClone(a),
        id: uuid(ctx.rng),
        parentIds: [a.id, b.id],
        generation: ctx.generation + 1,
      };
    }
    if (a.encoding === 'cppn') return crossoverCppn(a, b, ctx);
    if (a.encoding === 'developmental') return crossoverDevelopmental(a, b, ctx);
    return subtreeCrossoverDirect(a, b, ctx);
  }
}
