import {
  asDirectGraph,
  cloneDirectGraphData,
  collectSubtreeIds,
  listNodeIds,
} from '../encodings/directGraph.js';
import { asCppn } from '../encodings/cppn.js';
import type { BodyEdge, CrossoverStrategy, EvolutionContext, Genotype } from '../types.js';
import { pick, uuid } from '../util/rng.js';

function subtreeCrossoverDirect(a: Genotype, b: Genotype, ctx: EvolutionContext): Genotype {
  const da = cloneDirectGraphData(asDirectGraph(a));
  const db = asDirectGraph(b);

  const aIds = listNodeIds(da).filter((id) => id !== da.rootId);
  const bIds = listNodeIds(db).filter((id) => id !== db.rootId);
  if (aIds.length === 0 || bIds.length === 0) {
    return {
      id: uuid(ctx.rng),
      encoding: 'direct-graph',
      data: da,
      parentIds: [a.id, b.id],
      generation: ctx.generation + 1,
    };
  }

  const attachPoint = pick(aIds, ctx.rng);
  const donorRoot = pick(bIds, ctx.rng);
  const donorSubtree = collectSubtreeIds(db, donorRoot);

  // Remap donor ids
  const idMap = new Map<string, string>();
  for (const oldId of donorSubtree) {
    idMap.set(oldId, uuid(ctx.rng));
  }

  // Remove old subtree at attachPoint
  const oldSubtree = collectSubtreeIds(da, attachPoint);
  // Find parent edge to attachPoint and retarget
  let parentId: string | null = null;
  let replacedEdge: BodyEdge | undefined;
  for (const [nid, node] of Object.entries(da.nodes)) {
    const edge = node.children.find((e) => e.childNodeId === attachPoint);
    if (edge) {
      parentId = nid;
      // Keep the replaced limb's attachment geometry for the donor subtree —
      // a hardcoded offset collapsed all spliced limbs onto the same spot
      replacedEdge = structuredClone(edge);
      break;
    }
  }

  for (const id of oldSubtree) {
    if (id !== da.rootId) delete da.nodes[id];
  }
  for (const node of Object.values(da.nodes)) {
    node.children = node.children.filter((e) => !oldSubtree.has(e.childNodeId));
  }

  // Insert remapped donor nodes
  for (const oldId of donorSubtree) {
    const src = db.nodes[oldId]!;
    const newId = idMap.get(oldId)!;
    da.nodes[newId] = {
      ...structuredClone(src),
      id: newId,
      children: src.children
        .filter((e) => donorSubtree.has(e.childNodeId))
        .map((e) => ({
          ...structuredClone(e),
          childNodeId: idMap.get(e.childNodeId)!,
        })),
    };
  }

  const newRoot = idMap.get(donorRoot)!;
  if (parentId && da.nodes[parentId]) {
    const parent = da.nodes[parentId]!;
    // Re-add edge (may have been filtered), reusing the original transform
    parent.children.push({
      childNodeId: newRoot,
      transform: replacedEdge?.transform ?? {
        position: [0, -0.25, 0],
        rotation: [0, 0, 0, 1],
      },
      reflection: replacedEdge?.reflection,
    });
  } else {
    // Attach under genotype root
    da.nodes[da.rootId]!.children.push({
      childNodeId: newRoot,
      transform: { position: [0, -0.3, 0], rotation: [0, 0, 0, 1] },
    });
  }

  return {
    id: uuid(ctx.rng),
    encoding: 'direct-graph',
    data: da,
    parentIds: [a.id, b.id],
    generation: ctx.generation + 1,
  };
}

function crossoverCppn(a: Genotype, b: Genotype, ctx: EvolutionContext): Genotype {
  const da = structuredClone(asCppn(a));
  const db = asCppn(b);
  // Uniform crossover on matching innovation numbers; else take from A
  const bByInnov = new Map(db.connections.map((c) => [c.innovation, c]));
  da.connections = da.connections.map((c) => {
    const other = bByInnov.get(c.innovation);
    if (other && ctx.rng() < 0.5) return structuredClone(other);
    return c;
  });
  // Occasionally inherit a connection unique to B
  for (const c of db.connections) {
    if (![...da.connections].some((x) => x.innovation === c.innovation) && ctx.rng() < 0.2) {
      da.connections.push(structuredClone(c));
      // Ensure endpoints exist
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
      // Prefer first parent's encoding; just mutate-copy A
      return {
        ...structuredClone(a),
        id: uuid(ctx.rng),
        parentIds: [a.id, b.id],
        generation: ctx.generation + 1,
      };
    }
    if (a.encoding === 'cppn') return crossoverCppn(a, b, ctx);
    return subtreeCrossoverDirect(a, b, ctx);
  }
}
