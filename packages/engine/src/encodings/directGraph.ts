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

/** Minimal biped-ish seed creature for walk tasks. */
export function createSeedDirectGraph(rng: () => number, generation = 0): Genotype {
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
