import { asCppn, evaluateCppn } from './cppn.js';
import { asDirectGraph } from './directGraph.js';
import { growBody } from './developmental/grow.js';
import { computeChildAttachFrame } from '../kinematics/bodyKinematics.js';
import type {
  Genotype,
  NeuralController,
  Phenotype,
  RigidBodyGraph,
  RigidPart,
} from '../types.js';

/** Expand direct-graph genotype into a concrete rigid body graph (Sims-style). */
export function decodeDirectGraph(genotype: Genotype): Phenotype {
  const data = asDirectGraph(genotype);
  const parts: RigidPart[] = [];
  const controllerJoints: NeuralController['joints'] = [];

  type Frame = {
    nodeId: string;
    parentPartId?: string;
    position: [number, number, number];
    /** World-space hinge location (parent/child interface), if attached */
    attach?: [number, number, number];
    rotation: [number, number, number, number];
    depth: number;
    recursiveBudget: number;
  };

  const queue: Frame[] = [
    {
      nodeId: data.rootId,
      position: [0, 1.15, 0],
      rotation: [0, 0, 0, 1],
      depth: 0,
      recursiveBudget: 3,
    },
  ];

  let partCounter = 0;
  const visitedKeys = new Set<string>();

  while (queue.length) {
    const frame = queue.shift()!;
    const node = data.nodes[frame.nodeId];
    if (!node) continue;

    const visitKey = `${frame.nodeId}:${frame.depth}:${frame.parentPartId ?? 'root'}`;
    if (visitedKeys.has(visitKey) && frame.depth > 0) continue;
    visitedKeys.add(visitKey);

    const partId = `${node.id}#${partCounter++}`;
    // Clone so the phenotype never aliases the genotype's neuron arrays
    // (an in-place tweak downstream would otherwise corrupt the genome)
    const neurons = structuredClone(node.neurons);
    const part: RigidPart = {
      id: partId,
      shape: node.shape,
      dimensions: [...node.dimensions] as [number, number, number],
      position: frame.position,
      rotation: frame.rotation,
      parentId: frame.parentPartId,
      neurons,
    };

    if (frame.parentPartId) {
      part.joint = {
        type: node.joint.type,
        limits: [...node.joint.limits] as [number, number],
        axis: [...node.joint.axis] as [number, number, number],
        // Hinge at the limb attachment, not the child's center of mass
        anchor: frame.attach ?? frame.position,
      };
    }

    parts.push(part);
    controllerJoints.push({ partId, neurons });

    for (const edge of node.children) {
      const childNode = data.nodes[edge.childNodeId];
      if (!childNode) continue;

      const isRecursive = edge.childNodeId === frame.nodeId;
      if (isRecursive && frame.recursiveBudget <= 0) continue;

      let localPos = [...edge.transform.position] as [number, number, number];
      const childFrame = computeChildAttachFrame({
        parentPosition: frame.position,
        parentRotation: frame.rotation,
        parentDimensions: node.dimensions,
        localAttach: localPos,
        edgeRotation: edge.transform.rotation,
        reflection: edge.reflection,
        childShape: childNode.shape,
        childDimensions: childNode.dimensions,
      });

      queue.push({
        nodeId: edge.childNodeId,
        parentPartId: partId,
        position: childFrame.childComWorld,
        attach: childFrame.hingeWorld,
        rotation: childFrame.childRotation,
        depth: frame.depth + 1,
        recursiveBudget: isRecursive
          ? Math.min(frame.recursiveBudget - 1, edge.recursiveLimit ?? 2)
          : edge.recursiveLimit ?? frame.recursiveBudget,
      });
    }
  }

  const bodyPlan: RigidBodyGraph = {
    parts,
    rootId: parts[0]?.id ?? data.rootId,
  };

  return {
    bodyPlan,
    controller: {
      joints: controllerJoints,
      ...(data.rhythm ? { rhythm: { ...data.rhythm } } : {}),
    },
  };
}

/**
 * Decode CPPN into a coarse voxel-ish rigid approximation:
 * sample a grid, keep cells with material > 0.5 as boxes, attach neighbors.
 */
export function decodeCppn(genotype: Genotype): Phenotype {
  const data = asCppn(genotype);
  const res = data.resolution;
  const half = (res - 1) / 2;
  const cell = 0.18;
  const occupied: Array<{
    ix: number;
    iy: number;
    iz: number;
    muscle: [number, number, number];
  }> = [];

  for (let ix = 0; ix < res; ix++) {
    for (let iy = 0; iy < res; iy++) {
      for (let iz = 0; iz < res; iz++) {
        const x = (ix - half) / half;
        const y = (iy - half) / half;
        const z = (iz - half) / half;
        const out = evaluateCppn(data, { x, y, z });
        if ((out.material ?? 0) > 0.55) {
          occupied.push({
            ix,
            iy,
            iz,
            muscle: [out.muscle_x ?? 0, out.muscle_y ?? 0, out.muscle_z ?? 0],
          });
        }
      }
    }
  }

  if (occupied.length === 0) {
    // Fallback: single torso so simulation never gets empty phenotype
    occupied.push({ ix: Math.floor(half), iy: Math.floor(half), iz: Math.floor(half), muscle: [0, 0, 0] });
  }

  // Sort so lowest y is root-ish for standing
  occupied.sort((a, b) => a.iy - b.iy || a.ix - b.ix || a.iz - b.iz);

  const parts: RigidPart[] = [];
  const key = (c: { ix: number; iy: number; iz: number }) => `${c.ix},${c.iy},${c.iz}`;
  const indexByKey = new Map<string, number>();

  occupied.forEach((c, i) => {
    indexByKey.set(key(c), i);
    const partId = `v${i}`;
    const pos: [number, number, number] = [
      (c.ix - half) * cell,
      0.5 + c.iy * cell,
      (c.iz - half) * cell,
    ];
    const amp = Math.hypot(...c.muscle) || 0.4;
    parts.push({
      id: partId,
      shape: 'box',
      dimensions: [cell * 0.95, cell * 0.95, cell * 0.95],
      position: pos,
      rotation: [0, 0, 0, 1],
      parentId: i === 0 ? undefined : parts[0]!.id,
      joint:
        i === 0
          ? undefined
          : {
              type: 'hinge',
              limits: [-0.6, 0.6],
              axis: [0, 0, 1],
              anchor: pos,
            },
      neurons: [
        {
          kind: 'oscillator',
          frequency: 0.45 + Math.min(0.6, amp * 0.35),
          phase: c.muscle[0]! * Math.PI,
          amplitude: 0.35 + Math.min(1, amp) * 0.45,
        },
        { kind: 'motor', weight: 0.6 },
      ],
    });
  });

  // Prefer connecting to nearest lower neighbor when possible
  for (let i = 1; i < occupied.length; i++) {
    const c = occupied[i]!;
    const candidates = [
      { ix: c.ix, iy: c.iy - 1, iz: c.iz },
      { ix: c.ix - 1, iy: c.iy, iz: c.iz },
      { ix: c.ix + 1, iy: c.iy, iz: c.iz },
      { ix: c.ix, iy: c.iy, iz: c.iz - 1 },
      { ix: c.ix, iy: c.iy, iz: c.iz + 1 },
    ];
    let parentIdx = 0;
    for (const n of candidates) {
      const idx = indexByKey.get(key(n));
      if (idx !== undefined && idx < i) {
        parentIdx = idx;
        break;
      }
    }
    parts[i]!.parentId = parts[parentIdx]!.id;
    const parentPos = parts[parentIdx]!.position;
    const childPos = parts[i]!.position;
    const joint = parts[i]!.joint;
    if (joint) {
      joint.anchor = [
        (parentPos[0] + childPos[0]) * 0.5,
        (parentPos[1] + childPos[1]) * 0.5,
        (parentPos[2] + childPos[2]) * 0.5,
      ];
    }
  }

  return {
    bodyPlan: { parts, rootId: parts[0]!.id },
    controller: {
      joints: parts.map((p) => ({ partId: p.id, neurons: p.neurons })),
    },
  };
}

export function decode(genotype: Genotype): Phenotype {
  if (genotype.encoding === 'direct-graph') return decodeDirectGraph(genotype);
  if (genotype.encoding === 'cppn') return decodeCppn(genotype);
  if (genotype.encoding === 'developmental') return growBody(genotype);
  throw new Error(`Unknown encoding: ${(genotype as Genotype).encoding}`);
}
