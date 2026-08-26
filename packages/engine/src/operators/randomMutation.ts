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

/** Ops: 0 resize, 1 joint tweak, 2 neuron tweak, 3 add limb, 4 remove subtree. */
function pickApplicableOp(
  weighted: Array<{ op: number; weight: number }>,
  rng: () => number,
): number {
  const total = weighted.reduce((s, w) => s + w.weight, 0);
  let r = rng() * total;
  for (const w of weighted) {
    r -= w.weight;
    if (r < 0) return w.op;
  }
  return weighted[weighted.length - 1]!.op;
}

function mutateDirectGraph(genotype: Genotype, ctx: EvolutionContext): Genotype {
  const data = cloneDirectGraphData(asDirectGraph(genotype));
  const ids = listNodeIds(data);
  const s = mutationScale(ctx.generation);
  const walkBias = ctx.taskId !== 'swim';
  const nodeCap = walkBias ? 28 : 16;

  // Joint/neuron tweaks on the root are phenotypic no-ops (the root has no
  // parent joint and its neurons are never driven), so target attached nodes.
  const attachedIds = ids.filter((id) => id !== data.rootId);
  const neuronIds = attachedIds.filter((id) => data.nodes[id]!.neurons.length > 0);
  // Removable: subtree must not loop back to the root and must leave ≥2 nodes
  const removableIds = attachedIds.filter((id) => {
    const subtree = collectSubtreeIds(data, id);
    return !subtree.has(data.rootId) && ids.length - subtree.size >= 2;
  });

  // Only ops that can actually change the genome participate, so a mutation
  // is never a silent clone (previously ~20% of swim mutations were no-ops).
  const weighted: Array<{ op: number; weight: number }> = [
    { op: 0, weight: walkBias ? 0.18 : 0.2 },
  ];
  if (attachedIds.length > 0) weighted.push({ op: 1, weight: walkBias ? 0.18 : 0.2 });
  if (neuronIds.length > 0) weighted.push({ op: 2, weight: walkBias ? 0.19 : 0.2 });
  // On land, bias toward adding limbs (any count) over tall-torso reshaping
  if (ids.length < nodeCap) weighted.push({ op: 3, weight: walkBias ? 0.33 : 0.2 });
  if (removableIds.length > 0) weighted.push({ op: 4, weight: walkBias ? 0.12 : 0.2 });
  const op = pickApplicableOp(weighted, ctx.rng);

  if (op === 0) {
    // Resize a random node
    const id = pick(ids, ctx.rng);
    const node = data.nodes[id]!;
    node.dimensions = [
      clamp(perturb(node.dimensions[0], 0.08 * s, ctx.rng), 0.05, 1.2),
      clamp(perturb(node.dimensions[1], 0.08 * s, ctx.rng), 0.05, 1.5),
      clamp(perturb(node.dimensions[2], 0.08 * s, ctx.rng), 0.05, 1.2),
    ];
  } else if (op === 1) {
    // Tweak joint limits / axis
    const id = pick(attachedIds, ctx.rng);
    const node = data.nodes[id]!;
    if (node.joint.type !== 'hinge') {
      // Revive dead limbs: only hinges are actuated by the simulator
      node.joint.type = 'hinge';
      if (!node.neurons.some((n) => n.kind === 'oscillator')) {
        node.neurons.push(
          {
            kind: 'oscillator',
            frequency: 0.45 + ctx.rng() * 0.55,
            phase: ctx.rng() * Math.PI * 2,
            amplitude: 0.55 + ctx.rng() * 0.35,
            dutyCycle: walkBias ? 0.4 + ctx.rng() * 0.25 : 0.4 + ctx.rng() * 0.45,
          },
          { kind: 'motor', weight: 0.65 + ctx.rng() * 0.35 },
        );
      }
    }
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
  } else if (op === 2) {
    // Tweak neuron params
    const id = pick(neuronIds, ctx.rng);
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
  } else if (op === 3) {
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
  } else if (op === 4) {
    // Remove a non-root subtree (candidates pre-checked to keep the root
    // and leave at least a torso + one limb)
    const victim = pick(removableIds, ctx.rng);
    const subtree = collectSubtreeIds(data, victim);
    // Detach edges pointing into subtree
    for (const node of Object.values(data.nodes)) {
      node.children = node.children.filter((e) => !subtree.has(e.childNodeId));
    }
    for (const id of subtree) delete data.nodes[id];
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
  const s = mutationScale(ctx.generation);

  // Ops 0/1 need existing connections; only pick among applicable ops
  const ops: number[] = [2, 3];
  if (data.connections.length > 0) ops.push(0, 1);
  const op = pick(ops, ctx.rng);

  if (op === 0) {
    const c = pick(data.connections, ctx.rng);
    c.weight = clamp(c.weight + (ctx.rng() * 2 - 1) * 0.5 * s, -3, 3);
  } else if (op === 1) {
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
      data.nodes.filter((n) => n.kind !== 'output' && n.id !== hiddenId),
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
    // Step resolution without saturating into a no-op at the bounds
    let delta = ctx.rng() < 0.5 ? -1 : 1;
    if (data.resolution + delta < 4 || data.resolution + delta > 10) delta = -delta;
    data.resolution = clamp(data.resolution + delta, 4, 10);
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
