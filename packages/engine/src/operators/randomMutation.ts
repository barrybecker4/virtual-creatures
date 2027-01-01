import {
  asDirectGraph,
  DirectGraphEditor,
  listNodeIds,
} from '../encodings/directGraph.js';
import { mutateRhythm, newDrive } from '../encodings/rhythmGenes.js';
import { mutateDevelopmental } from '../encodings/developmental/vary.js';
import { asCppn, nextInnovation } from '../encodings/cppn.js';
import type {
  EvolutionContext,
  Genotype,
  MutationStrategy,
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

/**
 * Score above which a lineage is good enough to stop amputating it. Set to roughly what
 * strong creatures reach within 10-20 generations.
 */
function fitnessProtectThreshold(taskId: string | undefined): number {
  switch (taskId) {
    case 'swim':
      return 2;
    case 'jump':
      return 0.4;
    case 'reach':
      return 8.5; // standing still already scores about 6.9
    case 'climb':
      return 1; // past the first stair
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
    // Swim: favor add/mirror/extend fins over resize/neuron during structure phase
    weighted.push({ op: MUTATION_OPS.resize, weight: walkBias ? 0.1 : 0.08 });
    if (opts.hasAttached) weighted.push({ op: MUTATION_OPS.joint, weight: walkBias ? 0.12 : 0.14 });
    if (opts.hasNeurons) weighted.push({ op: MUTATION_OPS.neuron, weight: walkBias ? 0.12 : 0.1 });
    if (opts.canAdd) weighted.push({ op: MUTATION_OPS.addLimb, weight: walkBias ? 0.16 : 0.2 });
    if (opts.canAddTwo)
      weighted.push({ op: MUTATION_OPS.addTwoSegmentLeg, weight: walkBias ? 0.14 : 0.1 });
    if (opts.canExtend) weighted.push({ op: MUTATION_OPS.extendLimb, weight: walkBias ? 0.14 : 0.16 });
    if (opts.canAddChain)
      weighted.push({ op: MUTATION_OPS.addSegmentChain, weight: walkBias ? 0.1 : 0.08 });
    if (opts.canMirror) weighted.push({ op: MUTATION_OPS.mirrorLimb, weight: walkBias ? 0.1 : 0.14 });
    if (opts.canRemove && !protectMorphology)
      weighted.push({ op: MUTATION_OPS.removeSubtree, weight: walkBias ? 0.08 : 0.12 });
  } else {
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

function walkSwingAxis(rng: () => number): [number, number, number] {
  const axes: Array<[number, number, number]> = [
    [1, 0, 0],
    [0, 0, 1],
    [1, 0, 0],
    [0, 0, 1],
    [0, 1, 0],
  ];
  return pick(axes, rng);
}

function limbNeurons(rng: () => number, walkBias: boolean, phase: number) {
  return [
    {
      kind: 'oscillator' as const,
      frequency: 0.45 + rng() * 0.55,
      phase,
      amplitude: 0.55 + rng() * 0.35,
      dutyCycle: walkBias ? 0.4 + rng() * 0.25 : 0.4 + rng() * 0.45,
    },
    { kind: 'motor' as const, weight: 0.65 + rng() * 0.35 },
  ];
}

function mutateDirectGraph(genotype: Genotype, ctx: EvolutionContext): Genotype {
  const editor = DirectGraphEditor.fromClone(asDirectGraph(genotype), {
    rng: ctx.rng,
    taskId: ctx.taskId,
  });
  const data = editor.data;
  const ids = editor.nodeIds();
  const s = mutationScale(ctx.generation);
  const walkBias = ctx.taskId !== 'swim';
  const lineageFit = lineageFitnessHint(genotype, ctx);
  const protectMorphology = lineageFit >= fitnessProtectThreshold(ctx.taskId);
  const structurePhase = ctx.generation < STRUCTURE_GENS;

  const attachedIds = ids.filter((id) => id !== data.rootId);
  const neuronIds = attachedIds.filter((id) => data.nodes[id]!.neurons.length > 0);
  const removableIds = attachedIds.filter((id) => editor.canRemove(id));
  const tips = editor.leafNodeIds();

  const room = editor.roomFor();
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
      if (data.rhythm) {
        if (!node.neurons.some((n) => n.kind === 'linked')) {
          node.neurons = [newDrive(data, ctx.rng() * Math.PI * 2, undefined)];
        }
      } else if (!node.neurons.some((n) => n.kind === 'oscillator')) {
        node.neurons.push(...limbNeurons(ctx.rng, walkBias, ctx.rng() * Math.PI * 2));
      }
    }
    node.joint.limits = [
      clamp(perturb(node.joint.limits[0], 0.2 * s, ctx.rng), -1.5, -0.45),
      clamp(perturb(node.joint.limits[1], 0.2 * s, ctx.rng), 0.45, 1.5),
    ];
    if (ctx.rng() < 0.3) {
      node.joint.axis = walkBias
        ? walkSwingAxis(ctx.rng)
        : pick(
            [
              [1, 0, 0],
              [0, 1, 0],
              [0, 0, 1],
            ] as [number, number, number][],
            ctx.rng,
          );
    }
  } else if (op === MUTATION_OPS.neuron && data.rhythm) {
    mutateRhythm(data, ctx.rng, s);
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
    editor.addLimb(walkBias);
  } else if (op === MUTATION_OPS.addTwoSegmentLeg) {
    editor.addTwoSegmentLeg(walkBias);
  } else if (op === MUTATION_OPS.extendLimb) {
    if (!editor.extendLimb(walkBias)) {
      if (room >= 1) {
        editor.addLimb(walkBias);
        op = MUTATION_OPS.addLimb;
      }
    }
  } else if (op === MUTATION_OPS.addSegmentChain) {
    if (!editor.addSegmentChain(walkBias)) {
      if (room >= 1) {
        editor.addLimb(walkBias);
        op = MUTATION_OPS.addLimb;
      }
    }
  } else if (op === MUTATION_OPS.mirrorLimb) {
    if (!editor.mirrorLimb()) {
      if (room >= 1) {
        editor.addLimb(walkBias);
        op = MUTATION_OPS.addLimb;
      } else if (neuronIds.length > 0) {
        op = MUTATION_OPS.neuron;
        if (data.rhythm) mutateRhythm(data, ctx.rng, s);
        const id = pick(neuronIds, ctx.rng);
        const node = data.nodes[id]!;
        for (const n of node.neurons) {
          if (n.phase !== undefined) n.phase = (n.phase + 0.2) % (Math.PI * 2);
        }
      }
    }
  } else if (op === MUTATION_OPS.removeSubtree) {
    const victim = pick(removableIds, ctx.rng);
    editor.removeSubtree(victim);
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
    if (genotype.encoding === 'developmental') {
      return mutateDevelopmental(genotype, ctx, mutationScale(ctx.generation));
    }
    return mutateDirectGraph(genotype, ctx);
  }
}
