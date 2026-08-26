import { asCppn, evaluateCppn } from './cppn.js';
import { asDirectGraph } from './directGraph.js';
import type {
  Genotype,
  NeuralController,
  Phenotype,
  RigidBodyGraph,
  RigidPart,
} from '../types.js';

function mulQuat(
  a: [number, number, number, number],
  b: [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function rotateVec(
  q: [number, number, number, number],
  v: [number, number, number],
): [number, number, number] {
  const [x, y, z] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/**
 * Push a parent-local attach offset onto (or outside) the parent AABB surface
 * so limbs don't spawn nested inside the torso mesh.
 */
function attachOnParentSurface(
  local: [number, number, number],
  parentDims: [number, number, number],
): [number, number, number] {
  const half: [number, number, number] = [
    Math.max(0.04, parentDims[0] * 0.5),
    Math.max(0.04, parentDims[1] * 0.5),
    Math.max(0.04, parentDims[2] * 0.5),
  ];
  let [lx, ly, lz] = local;
  if (Math.hypot(lx, ly, lz) < 1e-4) {
    ly = -half[1];
  }
  const ax = Math.abs(lx) / half[0];
  const ay = Math.abs(ly) / half[1];
  const az = Math.abs(lz) / half[2];
  const t = Math.max(ax, ay, az, 1e-6);
  // Scale to the surface (t<1 → inside), then a small outward margin
  const s = (1 / t) * 1.06;
  return [lx * s, ly * s, lz * s];
}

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
      if (edge.reflection) localPos = [-localPos[0], localPos[1], localPos[2]];
      localPos = attachOnParentSurface(localPos, node.dimensions);

      const worldOffset = rotateVec(frame.rotation, localPos);
      const attach: [number, number, number] = [
        frame.position[0] + worldOffset[0],
        frame.position[1] + worldOffset[1],
        frame.position[2] + worldOffset[2],
      ];
      const len = Math.hypot(worldOffset[0], worldOffset[1], worldOffset[2]);
      const dir: [number, number, number] =
        len > 1e-5
          ? [worldOffset[0] / len, worldOffset[1] / len, worldOffset[2] / len]
          : [0, -1, 0];
      // Place the child's COM past the hinge so the limb articulates at the joint
      const along = Math.max(childNode.dimensions[1] * 0.55 + 0.05, 0.14);
      const childPos: [number, number, number] = [
        attach[0] + dir[0] * along,
        attach[1] + dir[1] * along,
        attach[2] + dir[2] * along,
      ];
      const childRot = mulQuat(frame.rotation, edge.transform.rotation);

      queue.push({
        nodeId: edge.childNodeId,
        parentPartId: partId,
        position: childPos,
        attach,
        rotation: childRot,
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
    controller: { joints: controllerJoints },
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
  throw new Error(`Unknown encoding: ${(genotype as Genotype).encoding}`);
}
