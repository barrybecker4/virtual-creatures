import type { BodyEdge, BodyNode, DirectGraphData, Genotype, NeuronSpec } from '../types.js';
import { uuid } from '../util/rng.js';

function createId(rng: () => number): string {
  return uuid(rng);
}

const IDENTITY_ROT: [number, number, number, number] = [0, 0, 0, 1];

function defaultNeurons(rng: () => number, dutyCycle = 1): NeuronSpec[] {
  return [
    {
      kind: 'oscillator',
      frequency: 0.45 + rng() * 0.7,
      phase: rng() * Math.PI * 2,
      amplitude: 0.45 + rng() * 0.4,
      dutyCycle,
    },
    { kind: 'motor', weight: 0.5 + rng() * 0.5 },
  ];
}

function gatedWalkNeurons(rng: () => number, phase?: number): NeuronSpec[] {
  return [
    {
      kind: 'oscillator',
      frequency: 0.5 + rng() * 0.35,
      phase: phase ?? rng() * Math.PI * 2,
      amplitude: 0.55 + rng() * 0.3,
      dutyCycle: 0.45 + rng() * 0.1,
    },
    { kind: 'motor', weight: 0.6 + rng() * 0.35 },
  ];
}

function makeNode(
  id: string,
  shape: 'box' | 'capsule',
  dims: [number, number, number],
  jointType: BodyNode['joint']['type'],
  neurons: NeuronSpec[],
): BodyNode {
  return {
    id,
    shape,
    dimensions: dims,
    joint: {
      type: jointType,
      limits: [-0.8, 0.8],
      axis: [0, 0, 1],
    },
    children: [],
    neurons,
  };
}

function paddleNeurons(
  rng: () => number,
  phase: number,
  frequency: number,
  dutyCycle?: number,
): NeuronSpec[] {
  const duty = dutyCycle ?? 0.5 + rng() * 0.2;
  return [
    {
      kind: 'oscillator',
      frequency,
      phase,
      amplitude: 0.75 + rng() * 0.2,
      dutyCycle: Math.min(0.7, Math.max(0.5, duty)),
    },
    { kind: 'motor', weight: 0.9 + rng() * 0.2 },
  ];
}

function attach(
  nodes: Record<string, BodyNode>,
  parent: string,
  child: string,
  pos: [number, number, number],
  reflection?: boolean,
): void {
  const edge: BodyEdge = {
    childNodeId: child,
    transform: { position: pos, rotation: [...IDENTITY_ROT] },
    reflection,
  };
  nodes[parent]!.children.push(edge);
}

function wrapGraph(
  rootId: string,
  nodes: Record<string, BodyNode>,
  rng: () => number,
  generation: number,
  template: string,
): Genotype {
  return {
    id: createId(rng),
    encoding: 'direct-graph',
    data: { rootId, nodes },
    parentIds: [],
    generation,
    metadata: { seedTemplate: template },
  };
}

/** Horizontal torso, vertical tail paddle, and two side fins — a drag-based swimmer. */
export function createSeedSwimmer(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const tailId = createId(rng);
  const finLId = createId(rng);
  const finRId = createId(rng);

  const torso = makeNode(torsoId, 'box', [0.72, 0.16, 0.22], 'fixed', defaultNeurons(rng));
  const tail = makeNode(
    tailId,
    'box',
    [0.28, 0.36, 0.08],
    'hinge',
    paddleNeurons(rng, 0, 0.9 + rng() * 0.2, 0.55 + rng() * 0.15),
  );
  tail.joint.axis = [0, 1, 0];
  tail.joint.limits = [-1.0, 1.0];

  const finL = makeNode(
    finLId,
    'box',
    [0.32, 0.05, 0.18],
    'hinge',
    paddleNeurons(rng, 0, 0.75 + rng() * 0.2, 0.55 + rng() * 0.15),
  );
  finL.joint.axis = [1, 0, 0];
  finL.joint.limits = [-0.7, 0.7];

  const finR = makeNode(
    finRId,
    'box',
    [0.32, 0.05, 0.18],
    'hinge',
    paddleNeurons(rng, Math.PI, 0.75 + rng() * 0.2, 0.55 + rng() * 0.15),
  );
  finR.joint.axis = [1, 0, 0];
  finR.joint.limits = [-0.7, 0.7];

  const nodes: Record<string, BodyNode> = {
    [torsoId]: torso,
    [tailId]: tail,
    [finLId]: finL,
    [finRId]: finR,
  };

  torso.children.push({
    childNodeId: tailId,
    transform: { position: [-0.4, 0, 0], rotation: [...IDENTITY_ROT] },
  });
  torso.children.push({
    childNodeId: finLId,
    transform: { position: [0.05, 0, 0.14], rotation: [...IDENTITY_ROT] },
  });
  torso.children.push({
    childNodeId: finRId,
    transform: { position: [0.05, 0, -0.14], rotation: [...IDENTITY_ROT] },
  });

  return wrapGraph(torsoId, nodes, rng, generation, 'swim-finned');
}

/** Tail-driven swimmer without side fins. */
export function createSeedTailSwimmer(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const midId = createId(rng);
  const tipId = createId(rng);

  const torso = makeNode(torsoId, 'box', [0.55, 0.18, 0.2], 'fixed', defaultNeurons(rng));
  const mid = makeNode(
    midId,
    'box',
    [0.3, 0.28, 0.08],
    'hinge',
    paddleNeurons(rng, 0, 0.85 + rng() * 0.25, 0.55 + rng() * 0.12),
  );
  mid.joint.axis = [0, 1, 0];
  mid.joint.limits = [-1.1, 1.1];
  const tip = makeNode(
    tipId,
    'box',
    [0.22, 0.32, 0.06],
    'hinge',
    paddleNeurons(rng, Math.PI * 0.35, 0.9 + rng() * 0.2, 0.5 + rng() * 0.15),
  );
  tip.joint.axis = [0, 1, 0];
  tip.joint.limits = [-1.0, 1.0];

  const nodes: Record<string, BodyNode> = {
    [torsoId]: torso,
    [midId]: mid,
    [tipId]: tip,
  };
  attach(nodes, torsoId, midId, [-0.35, 0, 0]);
  attach(nodes, midId, tipId, [-0.28, 0, 0]);
  return wrapGraph(torsoId, nodes, rng, generation, 'swim-tail');
}

/** Dual side paddles, no tall vertical tail. */
export function createSeedDualPaddleSwimmer(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const padLId = createId(rng);
  const padRId = createId(rng);

  const torso = makeNode(torsoId, 'box', [0.6, 0.14, 0.28], 'fixed', defaultNeurons(rng));
  const padL = makeNode(
    padLId,
    'box',
    [0.38, 0.04, 0.22],
    'hinge',
    paddleNeurons(rng, 0, 0.7 + rng() * 0.25, 0.5 + rng() * 0.15),
  );
  padL.joint.axis = [1, 0, 0];
  padL.joint.limits = [-0.85, 0.85];
  const padR = makeNode(
    padRId,
    'box',
    [0.38, 0.04, 0.22],
    'hinge',
    paddleNeurons(rng, Math.PI, 0.7 + rng() * 0.25, 0.5 + rng() * 0.15),
  );
  padR.joint.axis = [1, 0, 0];
  padR.joint.limits = [-0.85, 0.85];

  const nodes: Record<string, BodyNode> = {
    [torsoId]: torso,
    [padLId]: padL,
    [padRId]: padR,
  };
  attach(nodes, torsoId, padLId, [0.05, 0, 0.18]);
  attach(nodes, torsoId, padRId, [0.05, 0, -0.18], true);
  return wrapGraph(torsoId, nodes, rng, generation, 'swim-dual-paddle');
}

/** Asymmetric phase between left/right fins for roll/yaw variety. */
export function createSeedAsymSwimmer(rng: () => number, generation = 0): Genotype {
  const g = createSeedSwimmer(rng, generation);
  const data = asDirectGraph(g);
  const ids = listNodeIds(data).filter((id) => id !== data.rootId);
  if (ids.length >= 2) {
    const a = data.nodes[ids[0]!]!;
    const b = data.nodes[ids[1]!]!;
    if (a.neurons[0]) a.neurons[0].phase = 0.2;
    if (b.neurons[0]) b.neurons[0].phase = Math.PI * 0.65;
    if (a.neurons[0]) a.neurons[0].dutyCycle = 0.45 + rng() * 0.15;
    if (b.neurons[0]) b.neurons[0].dutyCycle = 0.6 + rng() * 0.1;
  }
  g.metadata = { ...g.metadata, seedTemplate: 'swim-asym' };
  return g;
}

/** Minimal biped-ish seed creature for walk tasks. */
export function createSeedWalker(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const legLId = createId(rng);
  const legRId = createId(rng);
  const footLId = createId(rng);
  const footRId = createId(rng);

  const phaseL = rng() * Math.PI * 2;
  const nodes: Record<string, BodyNode> = {
    [torsoId]: makeNode(torsoId, 'box', [0.4, 0.6, 0.3], 'fixed', defaultNeurons(rng)),
    [legLId]: makeNode(legLId, 'capsule', [0.12, 0.45, 0.12], 'hinge', gatedWalkNeurons(rng, phaseL)),
    [legRId]: makeNode(
      legRId,
      'capsule',
      [0.12, 0.45, 0.12],
      'hinge',
      gatedWalkNeurons(rng, phaseL + Math.PI),
    ),
    [footLId]: makeNode(footLId, 'box', [0.2, 0.08, 0.28], 'hinge', gatedWalkNeurons(rng, phaseL)),
    [footRId]: makeNode(
      footRId,
      'box',
      [0.2, 0.08, 0.28],
      'hinge',
      gatedWalkNeurons(rng, phaseL + Math.PI),
    ),
  };

  attach(nodes, torsoId, legLId, [-0.18, -0.35, 0]);
  attach(nodes, torsoId, legRId, [0.18, -0.35, 0], true);
  attach(nodes, legLId, footLId, [0, -0.28, 0.05]);
  attach(nodes, legRId, footRId, [0, -0.28, 0.05]);

  return wrapGraph(torsoId, nodes, rng, generation, 'walk-biped');
}

/** Four-legged walker with staggered phase offsets. */
export function createSeedQuadruped(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const fl = createId(rng);
  const fr = createId(rng);
  const bl = createId(rng);
  const br = createId(rng);

  const base = rng() * Math.PI * 2;
  const nodes: Record<string, BodyNode> = {
    [torsoId]: makeNode(torsoId, 'box', [0.55, 0.22, 0.32], 'fixed', defaultNeurons(rng)),
    [fl]: makeNode(fl, 'capsule', [0.1, 0.38, 0.1], 'hinge', gatedWalkNeurons(rng, base)),
    [fr]: makeNode(fr, 'capsule', [0.1, 0.38, 0.1], 'hinge', gatedWalkNeurons(rng, base + Math.PI)),
    [bl]: makeNode(bl, 'capsule', [0.1, 0.38, 0.1], 'hinge', gatedWalkNeurons(rng, base + Math.PI * 0.5)),
    [br]: makeNode(br, 'capsule', [0.1, 0.38, 0.1], 'hinge', gatedWalkNeurons(rng, base + Math.PI * 1.5)),
  };

  attach(nodes, torsoId, fl, [0.18, -0.2, 0.12]);
  attach(nodes, torsoId, fr, [0.18, -0.2, -0.12], true);
  attach(nodes, torsoId, bl, [-0.18, -0.2, 0.12]);
  attach(nodes, torsoId, br, [-0.18, -0.2, -0.12], true);

  return wrapGraph(torsoId, nodes, rng, generation, 'walk-quad');
}

/** Low crawler: flat torso with side limbs. */
export function createSeedCrawler(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const l1 = createId(rng);
  const r1 = createId(rng);
  const l2 = createId(rng);
  const r2 = createId(rng);

  const base = rng() * Math.PI * 2;
  const nodes: Record<string, BodyNode> = {
    [torsoId]: makeNode(torsoId, 'box', [0.5, 0.12, 0.28], 'fixed', defaultNeurons(rng)),
    [l1]: makeNode(l1, 'capsule', [0.08, 0.28, 0.08], 'hinge', gatedWalkNeurons(rng, base)),
    [r1]: makeNode(r1, 'capsule', [0.08, 0.28, 0.08], 'hinge', gatedWalkNeurons(rng, base + Math.PI)),
    [l2]: makeNode(l2, 'capsule', [0.08, 0.28, 0.08], 'hinge', gatedWalkNeurons(rng, base + 0.8)),
    [r2]: makeNode(r2, 'capsule', [0.08, 0.28, 0.08], 'hinge', gatedWalkNeurons(rng, base + Math.PI + 0.8)),
  };

  for (const id of [l1, r1, l2, r2]) {
    nodes[id]!.joint.axis = [0, 0, 1];
    nodes[id]!.joint.limits = [-0.9, 0.9];
  }

  attach(nodes, torsoId, l1, [0.12, -0.02, 0.2]);
  attach(nodes, torsoId, r1, [0.12, -0.02, -0.2], true);
  attach(nodes, torsoId, l2, [-0.12, -0.02, 0.2]);
  attach(nodes, torsoId, r2, [-0.12, -0.02, -0.2], true);

  return wrapGraph(torsoId, nodes, rng, generation, 'walk-crawler');
}

export type WalkSeedKind = 'biped' | 'quad' | 'crawler';
export type SwimSeedKind = 'finned' | 'tail' | 'dual-paddle' | 'asym';

const WALK_SEEDS: WalkSeedKind[] = ['biped', 'quad', 'crawler'];
const SWIM_SEEDS: SwimSeedKind[] = ['finned', 'tail', 'dual-paddle', 'asym'];

export function createWalkSeed(
  rng: () => number,
  generation = 0,
  kind?: WalkSeedKind,
): Genotype {
  const k = kind ?? WALK_SEEDS[Math.floor(rng() * WALK_SEEDS.length)]!;
  switch (k) {
    case 'quad':
      return createSeedQuadruped(rng, generation);
    case 'crawler':
      return createSeedCrawler(rng, generation);
    default:
      return createSeedWalker(rng, generation);
  }
}

export function createSwimSeed(
  rng: () => number,
  generation = 0,
  kind?: SwimSeedKind,
): Genotype {
  const k = kind ?? SWIM_SEEDS[Math.floor(rng() * SWIM_SEEDS.length)]!;
  switch (k) {
    case 'tail':
      return createSeedTailSwimmer(rng, generation);
    case 'dual-paddle':
      return createSeedDualPaddleSwimmer(rng, generation);
    case 'asym':
      return createSeedAsymSwimmer(rng, generation);
    default:
      return createSeedSwimmer(rng, generation);
  }
}

export function createSeedDirectGraph(
  rng: () => number,
  generation = 0,
  variant: 'walker' | 'swimmer' = 'walker',
): Genotype {
  return variant === 'swimmer' ? createSwimSeed(rng, generation) : createWalkSeed(rng, generation);
}

/** Fresh immigrant from the task seed bank (for generational injection). */
export function createImmigrantSeed(
  rng: () => number,
  taskId: string,
  generation: number,
): Genotype {
  const g =
    taskId === 'swim'
      ? createSwimSeed(rng, generation)
      : createWalkSeed(rng, generation);
  return {
    ...g,
    metadata: { ...g.metadata, immigrant: true },
  };
}

export function asDirectGraph(g: Genotype): DirectGraphData {
  if (g.encoding !== 'direct-graph') {
    throw new Error(`Expected direct-graph encoding, got ${g.encoding}`);
  }
  return g.data as DirectGraphData;
}

export function cloneDirectGraphData(data: DirectGraphData): DirectGraphData {
  return structuredClone(data);
}

export function listNodeIds(data: DirectGraphData): string[] {
  return Object.keys(data.nodes);
}

export function collectSubtreeIds(data: DirectGraphData, rootId: string): Set<string> {
  const out = new Set<string>();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    const node = data.nodes[id];
    if (!node) continue;
    for (const e of node.children) stack.push(e.childNodeId);
  }
  return out;
}
