import {
  asDirectGraph,
  cloneDirectGraphData,
  collectSubtreeIds,
  listNodeIds,
} from '../encodings/directGraph.js';
import { asCppn, nextInnovation } from '../encodings/cppn.js';
import type { BodyNode, EvolutionContext, Genotype, MutationStrategy } from '../types.js';
import { clamp, pick, uuid } from '../util/rng.js';

function perturb(v: number, scale: number, rng: () => number): number {
  return v + (rng() * 2 - 1) * scale;
}

/** Cool mutation magnitude over generations (annealing-style exploration → fine-tune). */
function mutationScale(generation: number): number {
  return Math.max(0.35, 1 - generation / 40);
}

function mutateDirectGraph(genotype: Genotype, ctx: EvolutionContext): Genotype {
  const data = cloneDirectGraphData(asDirectGraph(genotype));
  const ids = listNodeIds(data);
  const s = mutationScale(ctx.generation);
  const walkBias = ctx.taskId !== 'swim';

  // On land, bias toward adding limbs (any count) over tall-torso reshaping
  let op: number;
  if (walkBias) {
    const r = ctx.rng();
    if (r < 0.18) op = 0;
    else if (r < 0.36) op = 1;
    else if (r < 0.55) op = 2;
    else if (r < 0.88) op = 3; // add limb ~33%
    else op = 4;
  } else {
    op = Math.floor(ctx.rng() * 5);
  }

  if (op === 0 && ids.length > 0) {
    // Resize a random node
    const id = pick(ids, ctx.rng);
    const node = data.nodes[id]!;
    node.dimensions = [
      clamp(perturb(node.dimensions[0], 0.08 * s, ctx.rng), 0.05, 1.2),
      clamp(perturb(node.dimensions[1], 0.08 * s, ctx.rng), 0.05, 1.5),
      clamp(perturb(node.dimensions[2], 0.08 * s, ctx.rng), 0.05, 1.2),
    ];
  } else if (op === 1 && ids.length > 0) {
    // Tweak joint limits / axis
    const id = pick(ids, ctx.rng);
    const node = data.nodes[id]!;
    node.joint.limits = [
      clamp(perturb(node.joint.limits[0], 0.2 * s, ctx.rng), -1.5, -0.45),
      clamp(perturb(node.joint.limits[1], 0.2 * s, ctx.rng), 0.45, 1.5),
    ];
    if (ctx.rng() < 0.3) {
      // Prefer swing axes over yaw twist for limb propulsion
      const axes: Array<[number, number, number]> = walkBias
        ? [
            [1, 0, 0],
            [0, 0, 1],
            [1, 0, 0],
            [0, 0, 1],
            [0, 1, 0],
          ]
        : [
            [1, 0, 0],
            [0, 1, 0],
            [0, 0, 1],
          ];
      node.joint.axis = pick(axes, ctx.rng);
    }
  } else if (op === 2 && ids.length > 0) {
    // Tweak neuron params
    const id = pick(ids, ctx.rng);
    const node = data.nodes[id]!;
    for (const n of node.neurons) {
      if (n.frequency !== undefined)
        n.frequency = clamp(perturb(n.frequency, 0.15 * s, ctx.rng), 0.2, 1.6);
      if (n.phase !== undefined) n.phase = (n.phase + (ctx.rng() * 2 - 1) * 0.4 * s) % (Math.PI * 2);
      if (n.amplitude !== undefined)
        n.amplitude = clamp(perturb(n.amplitude, 0.15 * s, ctx.rng), 0.05, 1.5);
      if (n.weight !== undefined) n.weight = clamp(perturb(n.weight, 0.15 * s, ctx.rng), 0.05, 2);
      if (n.dutyCycle !== undefined) {
        const next = clamp(perturb(n.dutyCycle, 0.12 * s, ctx.rng), 0.15, 1);
        // Keep walk oscillators intermittent (gated steps) rather than always-on rolls
        n.dutyCycle = walkBias ? clamp(next, 0.25, 0.7) : next;
      } else if (n.kind === 'oscillator' && ctx.rng() < 0.35) {
        n.dutyCycle = walkBias
          ? clamp(0.4 + ctx.rng() * 0.2, 0.25, 0.7)
          : clamp(0.4 + ctx.rng() * 0.5, 0.15, 1);
      }
    }
  } else if (op === 3 && ids.length < (walkBias ? 28 : 16)) {
    // Add a limb (higher node cap on land so many-legged morphs can evolve)
    const parentId = pick(ids, ctx.rng);
    const parent = data.nodes[parentId]!;
    const childId = uuid(ctx.rng);
    const walkAxes: Array<[number, number, number]> = [
      [1, 0, 0],
      [0, 0, 1],
      [1, 0, 0],
      [0, 0, 1],
    ];
    const child: BodyNode = {
      id: childId,
      shape: ctx.rng() < 0.5 ? 'box' : 'capsule',
      dimensions: [0.1 + ctx.rng() * 0.2, 0.2 + ctx.rng() * 0.35, 0.1 + ctx.rng() * 0.2],
      joint: {
        type: 'hinge',
        limits: [-1.0, 1.0],
        axis: walkBias
          ? pick(walkAxes, ctx.rng)
          : pick(
              [
                [1, 0, 0],
                [0, 0, 1],
                [0, 1, 0],
              ],
              ctx.rng,
            ),
      },
      children: [],
      neurons: [
        {
          kind: 'oscillator',
          frequency: 0.45 + ctx.rng() * 0.55,
          phase: ctx.rng() * Math.PI * 2,
          amplitude: 0.55 + ctx.rng() * 0.35,
          dutyCycle: walkBias ? 0.4 + ctx.rng() * 0.25 : 0.4 + ctx.rng() * 0.45,
        },
        { kind: 'motor', weight: 0.65 + ctx.rng() * 0.35 },
      ],
    };
    data.nodes[childId] = child;
    // Attach outside the parent — radial offset on/near the surface, not nested inside
    const parentHalf = Math.max(
      parent.dimensions[0],
      parent.dimensions[1],
      parent.dimensions[2],
    ) * 0.5;
    const yaw = ctx.rng() * Math.PI * 2;
    const radial = parentHalf * (0.85 + ctx.rng() * 0.35);
    parent.children.push({
      childNodeId: childId,
      transform: {
        position: walkBias
          ? [
              Math.cos(yaw) * radial,
              -parent.dimensions[1] * (0.35 + ctx.rng() * 0.35),
              Math.sin(yaw) * radial * 0.85,
            ]
          : [
              (ctx.rng() * 2 - 1) * 0.25,
              -0.2 - ctx.rng() * 0.2,
              (ctx.rng() * 2 - 1) * 0.1,
            ],
        rotation: [0, 0, 0, 1],
      },
    });
  } else if (op === 4 && ids.length > 3) {
    // Remove a non-root leaf-ish node
    const candidates = ids.filter((id) => id !== data.rootId);
    const victim = pick(candidates, ctx.rng);
    const subtree = collectSubtreeIds(data, victim);
    // Detach edges pointing into subtree
    for (const node of Object.values(data.nodes)) {
      node.children = node.children.filter((e) => !subtree.has(e.childNodeId));
    }
    for (const id of subtree) delete data.nodes[id];
    // Safety: ensure root still exists
    if (!data.nodes[data.rootId]) {
      return genotype;
    }
  }

  return {
    id: uuid(ctx.rng),
    encoding: 'direct-graph',
    data,
    parentIds: [genotype.id],
    generation: ctx.generation + 1,
    metadata: { ...genotype.metadata, mutationOp: op },
  };
}

function mutateCppn(genotype: Genotype, ctx: EvolutionContext): Genotype {
  const data = structuredClone(asCppn(genotype));
  const op = Math.floor(ctx.rng() * 4);
  const s = mutationScale(ctx.generation);

  if (op === 0 && data.connections.length) {
    const c = pick(data.connections, ctx.rng);
    c.weight = clamp(c.weight + (ctx.rng() * 2 - 1) * 0.5 * s, -3, 3);
  } else if (op === 1 && data.connections.length) {
    const c = pick(data.connections, ctx.rng);
    c.enabled = !c.enabled;
  } else if (op === 2) {
    const maxId = Math.max(...data.nodes.map((n) => n.id));
    const hiddenId = maxId + 1;
    const acts = ['sin', 'gauss', 'tanh', 'sigmoid', 'relu'] as const;
    data.nodes.push({
      id: hiddenId,
      kind: 'hidden',
      activation: pick([...acts], ctx.rng),
    });
    const from = pick(
      data.nodes.filter((n) => n.kind !== 'output'),
      ctx.rng,
    );
    const to = pick(
      data.nodes.filter((n) => n.kind === 'output' || n.kind === 'hidden'),
      ctx.rng,
    );
    data.connections.push({
      from: from.id,
      to: to.id === from.id ? hiddenId : to.id,
      weight: ctx.rng() * 2 - 1,
      enabled: true,
      innovation: nextInnovation(),
    });
    data.connections.push({
      from: hiddenId,
      to: pick(
        data.nodes.filter((n) => n.kind === 'output'),
        ctx.rng,
      ).id,
      weight: ctx.rng() * 2 - 1,
      enabled: true,
      innovation: nextInnovation(),
    });
  } else {
    data.resolution = clamp(data.resolution + (ctx.rng() < 0.5 ? -1 : 1), 4, 10);
  }

  return {
    id: uuid(ctx.rng),
    encoding: 'cppn',
    data,
    parentIds: [genotype.id],
    generation: ctx.generation + 1,
  };
}

export class RandomMutation implements MutationStrategy {
  readonly name = 'random';

  async mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    if (genotype.encoding === 'cppn') return mutateCppn(genotype, ctx);
    return mutateDirectGraph(genotype, ctx);
  }
}
