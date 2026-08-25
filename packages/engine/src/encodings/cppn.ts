import type { CppnConnection, CppnData, CppnNode, Genotype } from '../types.js';
import { uuid } from '../util/rng.js';

const ACTIVATIONS: CppnNode['activation'][] = [
  'identity',
  'sigmoid',
  'tanh',
  'sin',
  'gauss',
  'relu',
];

let innovationCounter = 1000;

export function nextInnovation(): number {
  return innovationCounter++;
}

/** Minimal CPPN that maps (x,y,z,d,bias) → material + muscle axes. */
export function createSeedCppn(rng: () => number, generation = 0): Genotype {
  const inputs: CppnNode[] = [
    { id: 0, kind: 'input', activation: 'identity', inputName: 'x' },
    { id: 1, kind: 'input', activation: 'identity', inputName: 'y' },
    { id: 2, kind: 'input', activation: 'identity', inputName: 'z' },
    { id: 3, kind: 'input', activation: 'identity', inputName: 'd' },
    { id: 4, kind: 'input', activation: 'identity', inputName: 'bias' },
  ];
  const outputs: CppnNode[] = [
    { id: 5, kind: 'output', activation: 'sigmoid', channel: 'material' },
    { id: 6, kind: 'output', activation: 'tanh', channel: 'muscle_x' },
    { id: 7, kind: 'output', activation: 'tanh', channel: 'muscle_y' },
    { id: 8, kind: 'output', activation: 'tanh', channel: 'muscle_z' },
  ];

  const connections: CppnConnection[] = [];
  for (const out of outputs) {
    for (const inp of inputs) {
      connections.push({
        from: inp.id,
        to: out.id,
        weight: (rng() * 2 - 1) * 1.5,
        enabled: true,
        innovation: nextInnovation(),
      });
    }
  }

  // Add one hidden node for expressivity
  const hiddenId = 9;
  const hiddenAct = ACTIVATIONS[Math.floor(rng() * ACTIVATIONS.length)]!;
  const hidden: CppnNode = { id: hiddenId, kind: 'hidden', activation: hiddenAct };
  connections.push({
    from: 3,
    to: hiddenId,
    weight: rng() * 2 - 1,
    enabled: true,
    innovation: nextInnovation(),
  });
  connections.push({
    from: hiddenId,
    to: 5,
    weight: rng() * 2 - 1,
    enabled: true,
    innovation: nextInnovation(),
  });

  const data: CppnData = {
    nodes: [...inputs, ...outputs, hidden],
    connections,
    resolution: 6,
    outputs: ['material', 'muscle_x', 'muscle_y', 'muscle_z'],
  };

  return {
    id: uuid(rng),
    encoding: 'cppn',
    data,
    parentIds: [],
    generation,
  };
}

export function asCppn(g: Genotype): CppnData {
  if (g.encoding !== 'cppn') throw new Error(`Expected cppn encoding, got ${g.encoding}`);
  return g.data as CppnData;
}

export function activate(name: CppnNode['activation'], x: number): number {
  switch (name) {
    case 'identity':
      return x;
    case 'sigmoid':
      return 1 / (1 + Math.exp(-x));
    case 'tanh':
      return Math.tanh(x);
    case 'sin':
      return Math.sin(x);
    case 'gauss':
      return Math.exp(-x * x);
    case 'relu':
      return Math.max(0, x);
  }
}

/** Evaluate CPPN at a spatial point. Returns channel values. */
export function evaluateCppn(
  data: CppnData,
  coords: { x: number; y: number; z: number },
): Record<string, number> {
  const d = Math.sqrt(coords.x ** 2 + coords.y ** 2 + coords.z ** 2);
  const values = new Map<number, number>();

  for (const n of data.nodes) {
    if (n.kind === 'input') {
      const v =
        n.inputName === 'x'
          ? coords.x
          : n.inputName === 'y'
            ? coords.y
            : n.inputName === 'z'
              ? coords.z
              : n.inputName === 'd'
                ? d
                : 1;
      values.set(n.id, v);
    } else {
      values.set(n.id, 0);
    }
  }

  // Feed-forward in id order (inputs < hidden < outputs by construction)
  const order = [...data.nodes].sort((a, b) => a.id - b.id);
  for (const n of order) {
    if (n.kind === 'input') continue;
    let sum = 0;
    for (const c of data.connections) {
      if (!c.enabled || c.to !== n.id) continue;
      sum += (values.get(c.from) ?? 0) * c.weight;
    }
    values.set(n.id, activate(n.activation, sum));
  }

  const out: Record<string, number> = {};
  for (const n of data.nodes) {
    if (n.kind === 'output' && n.channel) {
      out[n.channel] = values.get(n.id) ?? 0;
    }
  }
  return out;
}
