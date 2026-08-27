import {
  asDirectGraph,
  cloneDirectGraphData,
  collectSubtreeIds,
  listNodeIds,
} from '../encodings/directGraph.js';
import { asCppn, nextInnovation } from '../encodings/cppn.js';
import type {
  BodyEdge,
  BodyNode,
  DirectGraphData,
  EvolutionContext,
  Genotype,
  MutationStrategy,
  NeuronSpec,
} from '../types.js';
import { clamp, pick, uuid } from '../util/rng.js';

/** Mutation ops for direct-graph. */
export const MUTATION_OPS = {
  resize: 0,
  joint: 1,
  neuron: 2,
  addLimb: 3,
  removeSubtree: 4,
  addTwoSegmentLeg: 5,
  mirrorLimb: 6,
  extendLimb: 7,
  addSegmentChain: 8,
} as const;

function perturb(v: number, scale: number, rng: () => number): number {
  return v + (rng() * 2 - 1) * scale;
}

/** Cool mutation magnitude over generations (annealing-style exploration → fine-tune). */
function mutationScale(generation: number): number {
  return Math.max(0.35, 1 - generation / 40);
}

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

/** Best fitness among this genotype / its parents in the latest evaluated generation. */
function lineageFitnessHint(genotype: Genotype, ctx: EvolutionContext): number {
  const metaFit = genotype.metadata?.parentFitness;
  let best = typeof metaFit === 'number' ? metaFit : 0;
  const lineageBest = genotype.metadata?.lineageBest;
  if (typeof lineageBest === 'number') best = Math.max(best, lineageBest);
  const latest = ctx.populationHistory[ctx.populationHistory.length - 1] ?? [];
  const ids = new Set([genotype.id, ...genotype.parentIds]);
  for (const f of latest) {
    if (ids.has(f.genotypeId)) best = Math.max(best, f.scalarFitness);
  }
  return best;
}

function fitnessProtectThreshold(taskId: string | undefined): number {
  switch (taskId) {
    case 'swim':
      return 4;
    case 'jump':
      return 0.4;
    case 'reach':
      return 3;
    default:
      return 1.5; // walk — only strong walkers lock against amputation
  }
}

/** Generations after which we shift weight from structure → control (growth still allowed). */
const STRUCTURE_GENS = 20;

function buildOpWeights(opts: {
  walkBias: boolean;
  canAdd: boolean;
  canAddTwo: boolean;
  canAddChain: boolean;
  canExtend: boolean;
  canMirror: boolean;
  canRemove: boolean;
  hasAttached: boolean;
  hasNeurons: boolean;
  structurePhase: boolean;
  protectMorphology: boolean;
}): Array<{ op: number; weight: number }> {
  const { walkBias, structurePhase, protectMorphology } = opts;
  const weighted: Array<{ op: number; weight: number }> = [];

  if (structurePhase) {
    // Early gens: grow and articulate body plans (protect only blocks amputation)
    weighted.push({ op: MUTATION_OPS.resize, weight: walkBias ? 0.1 : 0.15 });
    if (opts.hasAttached) weighted.push({ op: MUTATION_OPS.joint, weight: walkBias ? 0.12 : 0.16 });
    if (opts.hasNeurons) weighted.push({ op: MUTATION_OPS.neuron, weight: walkBias ? 0.12 : 0.16 });
    if (opts.canAdd) weighted.push({ op: MUTATION_OPS.addLimb, weight: walkBias ? 0.16 : 0.14 });
    if (opts.canAddTwo)
      weighted.push({ op: MUTATION_OPS.addTwoSegmentLeg, weight: walkBias ? 0.14 : 0.1 });
    if (opts.canExtend) weighted.push({ op: MUTATION_OPS.extendLimb, weight: walkBias ? 0.14 : 0.1 });
    if (opts.canAddChain)
      weighted.push({ op: MUTATION_OPS.addSegmentChain, weight: walkBias ? 0.1 : 0.08 });
    if (opts.canMirror) weighted.push({ op: MUTATION_OPS.mirrorLimb, weight: walkBias ? 0.1 : 0.08 });
    if (opts.canRemove && !protectMorphology)
      weighted.push({ op: MUTATION_OPS.removeSubtree, weight: walkBias ? 0.08 : 0.12 });
  } else {
    // Later gens: tune control, but keep non-trivial growth for morphological diversity
    weighted.push({ op: MUTATION_OPS.resize, weight: 0.1 });
    if (opts.hasAttached) weighted.push({ op: MUTATION_OPS.joint, weight: walkBias ? 0.22 : 0.22 });
    if (opts.hasNeurons) weighted.push({ op: MUTATION_OPS.neuron, weight: walkBias ? 0.26 : 0.24 });
    if (opts.canAdd) weighted.push({ op: MUTATION_OPS.addLimb, weight: walkBias ? 0.1 : 0.1 });
    if (opts.canAddTwo)
      weighted.push({ op: MUTATION_OPS.addTwoSegmentLeg, weight: walkBias ? 0.1 : 0.08 });
    if (opts.canExtend) weighted.push({ op: MUTATION_OPS.extendLimb, weight: walkBias ? 0.12 : 0.1 });
    if (opts.canAddChain)
      weighted.push({ op: MUTATION_OPS.addSegmentChain, weight: walkBias ? 0.08 : 0.06 });
    if (opts.canMirror) weighted.push({ op: MUTATION_OPS.mirrorLimb, weight: walkBias ? 0.08 : 0.08 });
    if (opts.canRemove && !protectMorphology) {
      weighted.push({ op: MUTATION_OPS.removeSubtree, weight: walkBias ? 0.04 : 0.08 });
    }
  }

  return weighted.length > 0 ? weighted : [{ op: MUTATION_OPS.resize, weight: 1 }];
}

function limbNeurons(
  rng: () => number,
  walkBias: boolean,
  phase: number,
): NeuronSpec[] {
  return [
    {
      kind: 'oscillator',
      frequency: 0.45 + rng() * 0.55,
      phase,
      amplitude: 0.55 + rng() * 0.35,
      dutyCycle: walkBias ? 0.4 + rng() * 0.25 : 0.4 + rng() * 0.45,
    },
    { kind: 'motor', weight: 0.65 + rng() * 0.35 },
  ];
}

function attachOffset(
  parent: BodyNode,
  walkBias: boolean,
  rng: () => number,
  yaw = rng() * Math.PI * 2,
): [number, number, number] {
  const parentHalf =
    Math.max(parent.dimensions[0], parent.dimensions[1], parent.dimensions[2]) * 0.5;
  const radial = parentHalf * (0.85 + rng() * 0.35);
  if (walkBias) {
    // ~70% classic downward legs; ~30% anterior / lateral for snakes & side limbs
    if (rng() < 0.3) {
      const anterior = rng() < 0.5;
      return anterior
        ? [-(parentHalf * (0.7 + rng() * 0.4)), (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.1]
        : [
            Math.cos(yaw) * radial * 0.6,
            (rng() - 0.5) * 0.06,
            Math.sin(yaw) * radial,
          ];
    }
    return [
      Math.cos(yaw) * radial,
      -parent.dimensions[1] * (0.35 + rng() * 0.35),
      Math.sin(yaw) * radial * 0.85,
    ];
  }
  return [(rng() * 2 - 1) * 0.25, -0.2 - rng() * 0.2, (rng() * 2 - 1) * 0.1];
}

function walkSwingAxis(rng: () => number): [number, number, number] {
  const axes: Array<[number, number, number]> = [
    [1, 0, 0],
    [0, 0, 1],
    [1, 0, 0],
    [0, 0, 1],
  ];
  return pick(axes, rng);
}

/** Leaf nodes (no children) excluding root — preferred sites for distal growth. */
function leafIds(data: DirectGraphData): string[] {
  return listNodeIds(data).filter(
    (id) => id !== data.rootId && data.nodes[id]!.children.length === 0,
  );
}

function pickLimbParent(data: DirectGraphData, rng: () => number): string {
  const ids = listNodeIds(data);
  const leaves = leafIds(data);
  const r = rng();
  if (r < 0.5 && leaves.length > 0) return pick(leaves, rng);
  if (r < 0.8) return data.rootId;
  return pick(ids, rng);
}

function addSingleLimb(data: DirectGraphData, ctx: EvolutionContext, walkBias: boolean): void {
  const parentId = pickLimbParent(data, ctx.rng);
  const parent = data.nodes[parentId]!;
  const childId = uuid(ctx.rng);
  const child: BodyNode = {
    id: childId,
    shape: ctx.rng() < 0.5 ? 'box' : 'capsule',
    dimensions: [0.1 + ctx.rng() * 0.2, 0.2 + ctx.rng() * 0.35, 0.1 + ctx.rng() * 0.2],
    joint: {
      type: 'hinge',
      limits: [-1.0, 1.0],
      axis: walkBias
        ? walkSwingAxis(ctx.rng)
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
    neurons: limbNeurons(ctx.rng, walkBias, ctx.rng() * Math.PI * 2),
  };
  data.nodes[childId] = child;
  parent.children.push({
    childNodeId: childId,
    transform: {
      position: attachOffset(parent, walkBias, ctx.rng),
      rotation: [0, 0, 0, 1],
    },
  });
}

/** Append a hinged segment onto a leaf tip — rigid rod → jointed appendage. */
function extendLimb(data: DirectGraphData, ctx: EvolutionContext, walkBias: boolean): boolean {
  const tips = leafIds(data);
  if (tips.length === 0) return false;
  const tipId = pick(tips, ctx.rng);
  const tip = data.nodes[tipId]!;
  const segId = uuid(ctx.rng);
  const phase =
    tip.neurons.find((n) => n.kind === 'oscillator')?.phase ?? ctx.rng() * Math.PI * 2;
  const axis = tip.joint.axis
    ? ([...tip.joint.axis] as [number, number, number])
    : walkBias
      ? walkSwingAxis(ctx.rng)
      : ([1, 0, 0] as [number, number, number]);
  const seg: BodyNode = {
    id: segId,
    shape: 'capsule',
    dimensions: [
      Math.max(0.06, tip.dimensions[0] * 0.85),
      Math.max(0.12, tip.dimensions[1] * (0.7 + ctx.rng() * 0.3)),
      Math.max(0.06, tip.dimensions[2] * 0.85),
    ] as [number, number, number],
    joint: { type: 'hinge', limits: [-1.1, 0.5], axis },
    children: [],
    neurons: limbNeurons(ctx.rng, walkBias, phase + 0.35),
  };
  data.nodes[segId] = seg;
  tip.children.push({
    childNodeId: segId,
    transform: {
      position: [0, -tip.dimensions[1] * 0.85, 0],
      rotation: [0, 0, 0, 1],
    },
  });
  return true;
}

/** Short anterior/posterior chain for snake-like body growth. */
function addSegmentChain(data: DirectGraphData, ctx: EvolutionContext, walkBias: boolean): boolean {
  const nodeCap = ctx.taskId !== 'swim' ? 28 : 16;
  const room = nodeCap - listNodeIds(data).length;
  if (room < 2) return false;
  const chainLen = Math.min(room, 2 + (ctx.rng() < 0.5 ? 1 : 0)); // 2–3
  const tips = leafIds(data);
  // Prefer extending from a leaf tip or root along body axis
  const startId =
    tips.length > 0 && ctx.rng() < 0.65 ? pick(tips, ctx.rng) : data.rootId;
  let parent = data.nodes[startId]!;
  const basePhase = ctx.rng() * Math.PI * 2;
  for (let i = 0; i < chainLen; i++) {
    const id = uuid(ctx.rng);
    const seg: BodyNode = {
      id,
      shape: 'capsule',
      dimensions: [
        0.08 + ctx.rng() * 0.05,
        0.16 + ctx.rng() * 0.1,
        0.08 + ctx.rng() * 0.05,
      ] as [number, number, number],
      joint: {
        type: 'hinge',
        limits: [-0.8, 0.8],
        axis: walkBias ? ([0, 1, 0] as [number, number, number]) : walkSwingAxis(ctx.rng),
      },
      children: [],
      neurons: limbNeurons(ctx.rng, walkBias, basePhase + i * 0.55),
    };
    data.nodes[id] = seg;
    const alongX = walkBias && startId !== data.rootId ? true : ctx.rng() < 0.5;
    parent.children.push({
      childNodeId: id,
      transform: {
        position: alongX
          ? ([-parent.dimensions[0] * 0.7 - parent.dimensions[1] * 0.3, 0, 0] as [
              number,
              number,
              number,
            ])
          : attachOffset(parent, walkBias, ctx.rng),
        rotation: [0, 0, 0, 1],
      },
    });
    parent = seg;
  }
  return true;
}

/** Thigh + shin chain — multi-joint appendage in one mutation. */
function addTwoSegmentLeg(data: DirectGraphData, ctx: EvolutionContext, walkBias: boolean): void {
  const ids = listNodeIds(data);
  // Prefer attaching to root for stable stance legs
  const parentId = ctx.rng() < 0.7 ? data.rootId : pick(ids, ctx.rng);
  const parent = data.nodes[parentId]!;
  const thighId = uuid(ctx.rng);
  const shinId = uuid(ctx.rng);
  const axis: [number, number, number] = walkBias
    ? walkSwingAxis(ctx.rng)
    : pick(
        [
          [1, 0, 0],
          [0, 0, 1],
        ] as [number, number, number][],
        ctx.rng,
      );
  const phase = ctx.rng() * Math.PI * 2;
  const thigh: BodyNode = {
    id: thighId,
    shape: 'capsule',
    dimensions: [
      0.1 + ctx.rng() * 0.08,
      0.22 + ctx.rng() * 0.18,
      0.1 + ctx.rng() * 0.08,
    ] as [number, number, number],
    joint: { type: 'hinge', limits: [-1.0, 1.0], axis },
    children: [],
    neurons: limbNeurons(ctx.rng, walkBias, phase),
  };
  const shin: BodyNode = {
    id: shinId,
    shape: 'capsule',
    dimensions: [
      0.08 + ctx.rng() * 0.06,
      0.2 + ctx.rng() * 0.16,
      0.08 + ctx.rng() * 0.06,
    ] as [number, number, number],
    joint: { type: 'hinge', limits: [-1.1, 0.4], axis },
    children: [],
    neurons: limbNeurons(ctx.rng, walkBias, phase + Math.PI * 0.35),
  };
  data.nodes[thighId] = thigh;
  data.nodes[shinId] = shin;
  parent.children.push({
    childNodeId: thighId,
    transform: {
      position: attachOffset(parent, walkBias, ctx.rng),
      rotation: [0, 0, 0, 1],
    },
  });
  thigh.children.push({
    childNodeId: shinId,
    transform: {
      position: [0, -thigh.dimensions[1] * 0.85, 0],
      rotation: [0, 0, 0, 1],
    },
  });
}

function findParentEdge(
  data: DirectGraphData,
  childId: string,
): { parentId: string; edge: BodyEdge } | null {
  for (const [parentId, node] of Object.entries(data.nodes)) {
    const edge = node.children.find((e) => e.childNodeId === childId);
    if (edge) return { parentId, edge };
  }
  return null;
}

/** Mirror a limb subtree across the sagittal (XY) plane with antiphase oscillators. */
function mirrorLimb(data: DirectGraphData, ctx: EvolutionContext): boolean {
  const attached = listNodeIds(data).filter((id) => id !== data.rootId);
  // Prefer direct children of the root (primary appendages)
  const rootChildIds = data.nodes[data.rootId]!.children.map((e) => e.childNodeId);
  const candidates = rootChildIds.length > 0 ? rootChildIds : attached;
  if (candidates.length === 0) return false;

  const sourceId = pick(candidates, ctx.rng);
  const link = findParentEdge(data, sourceId);
  if (!link) return false;

  const subtree = collectSubtreeIds(data, sourceId);
  const nodeCap = ctx.taskId !== 'swim' ? 28 : 16;
  if (listNodeIds(data).length + subtree.size > nodeCap) return false;

  const idMap = new Map<string, string>();
  for (const oldId of subtree) idMap.set(oldId, uuid(ctx.rng));

  for (const oldId of subtree) {
    const src = data.nodes[oldId]!;
    const newId = idMap.get(oldId)!;
    const neurons = src.neurons.map((n) => {
      const copy = { ...n };
      if (copy.phase !== undefined) copy.phase = (copy.phase + Math.PI) % (Math.PI * 2);
      return copy;
    });
    data.nodes[newId] = {
      id: newId,
      shape: src.shape,
      dimensions: [...src.dimensions] as [number, number, number],
      joint: {
        type: src.joint.type,
        limits: [...src.joint.limits] as [number, number],
        axis: [...src.joint.axis] as [number, number, number],
      },
      children: src.children
        .filter((e) => subtree.has(e.childNodeId))
        .map((e) => ({
          childNodeId: idMap.get(e.childNodeId)!,
          transform: {
            position: [...e.transform.position] as [number, number, number],
            rotation: [...e.transform.rotation] as [number, number, number, number],
          },
          reflection: true,
        })),
      neurons,
    };
  }

  const mirroredPos: [number, number, number] = [
    link.edge.transform.position[0],
    link.edge.transform.position[1],
    -link.edge.transform.position[2],
  ];
  // If already near the midplane, push the mirror to the opposite side
  if (Math.abs(mirroredPos[2]) < 0.04) {
    mirroredPos[2] = mirroredPos[2] <= 0 ? -0.18 : 0.18;
  }

  data.nodes[link.parentId]!.children.push({
    childNodeId: idMap.get(sourceId)!,
    transform: {
      position: mirroredPos,
      rotation: [...link.edge.transform.rotation] as [number, number, number, number],
    },
    reflection: true,
  });
  return true;
}

function mutateDirectGraph(genotype: Genotype, ctx: EvolutionContext): Genotype {
  const data = cloneDirectGraphData(asDirectGraph(genotype));
  const ids = listNodeIds(data);
  const s = mutationScale(ctx.generation);
  const walkBias = ctx.taskId !== 'swim';
  const nodeCap = walkBias ? 28 : 16;
  const lineageFit = lineageFitnessHint(genotype, ctx);
  // Protect only blocks amputation — growth stays available
  const protectMorphology = lineageFit >= fitnessProtectThreshold(ctx.taskId);
  const structurePhase = ctx.generation < STRUCTURE_GENS;

  const attachedIds = ids.filter((id) => id !== data.rootId);
  const neuronIds = attachedIds.filter((id) => data.nodes[id]!.neurons.length > 0);
  const removableIds = attachedIds.filter((id) => {
    const subtree = collectSubtreeIds(data, id);
    return !subtree.has(data.rootId) && ids.length - subtree.size >= 2;
  });
  const tips = leafIds(data);

  const room = nodeCap - ids.length;
  const weighted = buildOpWeights({
    walkBias,
    canAdd: room >= 1,
    canAddTwo: room >= 2,
    canAddChain: room >= 2,
    canExtend: tips.length > 0 && room >= 1,
    canMirror: attachedIds.length > 0 && room >= 1,
    canRemove: removableIds.length > 0,
    hasAttached: attachedIds.length > 0,
    hasNeurons: neuronIds.length > 0,
    structurePhase,
    protectMorphology,
  });
  let op = pickApplicableOp(weighted, ctx.rng);

  if (op === MUTATION_OPS.resize) {
    const id = pick(ids, ctx.rng);
    const node = data.nodes[id]!;
    node.dimensions = [
      clamp(perturb(node.dimensions[0], 0.08 * s, ctx.rng), 0.05, 1.2),
      clamp(perturb(node.dimensions[1], 0.08 * s, ctx.rng), 0.05, 1.5),
      clamp(perturb(node.dimensions[2], 0.08 * s, ctx.rng), 0.05, 1.2),
    ];
  } else if (op === MUTATION_OPS.joint) {
    const id = pick(attachedIds, ctx.rng);
    const node = data.nodes[id]!;
    if (node.joint.type !== 'hinge') {
      node.joint.type = 'hinge';
      if (!node.neurons.some((n) => n.kind === 'oscillator')) {
        node.neurons.push(...limbNeurons(ctx.rng, walkBias, ctx.rng() * Math.PI * 2));
      }
    }
    node.joint.limits = [
      clamp(perturb(node.joint.limits[0], 0.2 * s, ctx.rng), -1.5, -0.45),
      clamp(perturb(node.joint.limits[1], 0.2 * s, ctx.rng), 0.45, 1.5),
    ];
    if (ctx.rng() < 0.3) {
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
  } else if (op === MUTATION_OPS.neuron) {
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
        n.dutyCycle = walkBias ? clamp(next, 0.25, 0.7) : next;
      } else if (n.kind === 'oscillator' && ctx.rng() < 0.35) {
        n.dutyCycle = walkBias
          ? clamp(0.4 + ctx.rng() * 0.2, 0.25, 0.7)
          : clamp(0.4 + ctx.rng() * 0.5, 0.15, 1);
      }
    }
  } else if (op === MUTATION_OPS.addLimb) {
    addSingleLimb(data, ctx, walkBias);
  } else if (op === MUTATION_OPS.addTwoSegmentLeg) {
    addTwoSegmentLeg(data, ctx, walkBias);
  } else if (op === MUTATION_OPS.extendLimb) {
    if (!extendLimb(data, ctx, walkBias)) {
      if (room >= 1) {
        addSingleLimb(data, ctx, walkBias);
        op = MUTATION_OPS.addLimb;
      }
    }
  } else if (op === MUTATION_OPS.addSegmentChain) {
    if (!addSegmentChain(data, ctx, walkBias)) {
      if (room >= 1) {
        addSingleLimb(data, ctx, walkBias);
        op = MUTATION_OPS.addLimb;
      }
    }
  } else if (op === MUTATION_OPS.mirrorLimb) {
    if (!mirrorLimb(data, ctx)) {
      // Fallback if mirror couldn't apply
      if (room >= 1) {
        addSingleLimb(data, ctx, walkBias);
        op = MUTATION_OPS.addLimb;
      } else if (neuronIds.length > 0) {
        op = MUTATION_OPS.neuron;
        const id = pick(neuronIds, ctx.rng);
        const node = data.nodes[id]!;
        for (const n of node.neurons) {
          if (n.phase !== undefined) n.phase = (n.phase + 0.2) % (Math.PI * 2);
        }
      }
    }
  } else if (op === MUTATION_OPS.removeSubtree) {
    const victim = pick(removableIds, ctx.rng);
    const subtree = collectSubtreeIds(data, victim);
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
    metadata: { ...stripLlmMetadata(genotype.metadata), mutationOp: op },
  };
}

function stripLlmMetadata(meta?: Record<string, unknown>): Record<string, unknown> {
  if (!meta) return {};
  const { llmReasoning: _, ...rest } = meta;
  return { ...rest };
}

function mutateCppn(genotype: Genotype, ctx: EvolutionContext): Genotype {
  const data = structuredClone(asCppn(genotype));
  const s = mutationScale(ctx.generation);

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
