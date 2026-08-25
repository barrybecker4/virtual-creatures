import type { BodyEdge, BodyNode, DirectGraphData, Genotype, NeuronSpec } from '../types.js';
import { uuid } from '../util/rng.js';

function createId(rng: () => number): string {
  return uuid(rng);
}

const IDENTITY_ROT: [number, number, number, number] = [0, 0, 0, 1];

function defaultNeurons(rng: () => number): NeuronSpec[] {
  return [
    {
      kind: 'oscillator',
      frequency: 0.45 + rng() * 0.7,
      phase: rng() * Math.PI * 2,
      amplitude: 0.45 + rng() * 0.4,
    },
    { kind: 'motor', weight: 0.5 + rng() * 0.5 },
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

function paddleNeurons(rng: () => number, phase: number, frequency: number): NeuronSpec[] {
  return [
    {
      kind: 'oscillator',
      frequency,
      phase,
      amplitude: 0.7 + rng() * 0.2,
    },
    { kind: 'motor', weight: 0.9 + rng() * 0.2 },
  ];
}

/** Horizontal torso, vertical tail paddle, and two side fins — a drag-based swimmer. */
export function createSeedSwimmer(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const tailId = createId(rng);
  const finLId = createId(rng);
  const finRId = createId(rng);

  const torso = makeNode(torsoId, 'box', [0.72, 0.16, 0.22], 'fixed', defaultNeurons(rng));
  const tail = makeNode(tailId, 'box', [0.28, 0.36, 0.08], 'hinge', paddleNeurons(rng, 0, 0.9 + rng() * 0.2));
  tail.joint.axis = [0, 1, 0];
  tail.joint.limits = [-1.0, 1.0];

  const finL = makeNode(finLId, 'box', [0.32, 0.05, 0.18], 'hinge', paddleNeurons(rng, 0, 0.75 + rng() * 0.2));
  finL.joint.axis = [1, 0, 0];
  finL.joint.limits = [-0.7, 0.7];

  const finR = makeNode(finRId, 'box', [0.32, 0.05, 0.18], 'hinge', paddleNeurons(rng, Math.PI, 0.75 + rng() * 0.2));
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

  return {
    id: createId(rng),
    encoding: 'direct-graph',
    data: { rootId: torsoId, nodes },
    parentIds: [],
    generation,
  };
}

/** Minimal biped-ish seed creature for walk tasks. */
export function createSeedWalker(rng: () => number, generation = 0): Genotype {
  const torsoId = createId(rng);
  const legLId = createId(rng);
  const legRId = createId(rng);
  const footLId = createId(rng);
  const footRId = createId(rng);

  const nodes: Record<string, BodyNode> = {
    [torsoId]: makeNode(torsoId, 'box', [0.4, 0.6, 0.3], 'fixed', defaultNeurons(rng)),
    [legLId]: makeNode(legLId, 'capsule', [0.12, 0.45, 0.12], 'hinge', defaultNeurons(rng)),
    [legRId]: makeNode(legRId, 'capsule', [0.12, 0.45, 0.12], 'hinge', defaultNeurons(rng)),
    [footLId]: makeNode(footLId, 'box', [0.2, 0.08, 0.28], 'hinge', defaultNeurons(rng)),
    [footRId]: makeNode(footRId, 'box', [0.2, 0.08, 0.28], 'hinge', defaultNeurons(rng)),
  };

  const attach = (
    parent: string,
    child: string,
    pos: [number, number, number],
    reflection?: boolean,
  ): void => {
    const edge: BodyEdge = {
      childNodeId: child,
      transform: { position: pos, rotation: [...IDENTITY_ROT] },
      reflection,
    };
    nodes[parent]!.children.push(edge);
  };

  attach(torsoId, legLId, [-0.18, -0.35, 0]);
  attach(torsoId, legRId, [0.18, -0.35, 0], true);
  attach(legLId, footLId, [0, -0.28, 0.05]);
  attach(legRId, footRId, [0, -0.28, 0.05]);

  // Phase-offset legs for walking gait bias
  nodes[legRId]!.neurons[0]!.phase = (nodes[legLId]!.neurons[0]!.phase ?? 0) + Math.PI;

  const data: DirectGraphData = { rootId: torsoId, nodes };

  return {
    id: createId(rng),
    encoding: 'direct-graph',
    data,
    parentIds: [],
    generation,
  };
}

export function createSeedDirectGraph(
  rng: () => number,
  generation = 0,
  variant: 'walker' | 'swimmer' = 'walker',
): Genotype {
  return variant === 'swimmer' ? createSeedSwimmer(rng, generation) : createSeedWalker(rng, generation);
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
