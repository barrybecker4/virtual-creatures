import type { LLMBodyNode, LLMChildRef } from '@vc/shared';
import type { BodyEdge, BodyNode, DirectGraphData, NeuronSpec } from '../types.js';
import { pick, uuid } from '../util/rng.js';
import { cloneDirectGraphData, collectSubtreeIds, listNodeIds } from './directGraphOps.js';

export { cloneDirectGraphData, collectSubtreeIds, listNodeIds } from './directGraphOps.js';

/** Context for stochastic topology edits (mutation, crossover). */
export interface DirectGraphEditorContext {
  rng: () => number;
  taskId?: string;
}

/** Max body nodes by task — enforced at every topology edit. */
export function nodeCapForTask(taskId?: string): number {
  return taskId !== 'swim' ? 28 : 16;
}

function limbNeurons(rng: () => number, walkBias: boolean, phase: number): NeuronSpec[] {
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
    if (rng() < 0.3) {
      const anterior = rng() < 0.5;
      return anterior
        ? [-(parentHalf * (0.7 + rng() * 0.4)), (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.1]
        : [Math.cos(yaw) * radial * 0.6, (rng() - 0.5) * 0.06, Math.sin(yaw) * radial];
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

function childIdOf(ref: LLMChildRef): string {
  return typeof ref === 'string' ? ref : ref.id;
}

function transformFromChildRef(
  ref: LLMChildRef,
): { position: [number, number, number]; rotation: [number, number, number, number] } | undefined {
  if (typeof ref === 'string') return undefined;
  if (!ref.position) return undefined;
  return {
    position: ref.position,
    rotation: ref.rotation ?? [0, 0, 0, 1],
  };
}

function buildEdgeTransformMap(nodes: Record<string, BodyNode>): Map<string, BodyEdge> {
  const map = new Map<string, BodyEdge>();
  for (const n of Object.values(nodes)) {
    for (const edge of n.children) {
      map.set(`${n.id}:${edge.childNodeId}`, edge);
    }
  }
  return map;
}

/** Default limb attachment when the LLM adds topology without explicit transforms. */
export function defaultEdgeTransform(
  childIndex: number,
  taskId?: string,
): { position: [number, number, number]; rotation: [number, number, number, number] } {
  if (taskId === 'swim') {
    return { position: [0.05, 0, 0.14], rotation: [0, 0, 0, 1] };
  }
  const slots: [number, number, number][] = [
    [-0.18, -0.35, 0.12],
    [0.18, -0.35, 0.12],
    [-0.18, -0.35, -0.12],
    [0.18, -0.35, -0.12],
    [0, -0.35, 0.18],
    [-0.18, -0.35, 0],
    [-0.28, 0, 0],
    [0.12, -0.02, 0.22],
    [0.12, -0.02, -0.22],
    [-0.12, 0, 0.2],
  ];
  return { position: slots[childIndex % slots.length]!, rotation: [0, 0, 0, 1] };
}

/**
 * Deep module for direct-graph body-plan topology.
 * All structural edits (add, extend, mirror, graft, remove, LLM rebuild) go through here.
 */
export class DirectGraphEditor {
  constructor(
    readonly data: DirectGraphData,
    private readonly ctx: DirectGraphEditorContext,
  ) {}

  static open(data: DirectGraphData, ctx: DirectGraphEditorContext): DirectGraphEditor {
    return new DirectGraphEditor(data, ctx);
  }

  static fromClone(data: DirectGraphData, ctx: DirectGraphEditorContext): DirectGraphEditor {
    return new DirectGraphEditor(cloneDirectGraphData(data), ctx);
  }

  nodeIds(): string[] {
    return listNodeIds(this.data);
  }

  nodeCount(): number {
    return this.nodeIds().length;
  }

  nodeCap(): number {
    return nodeCapForTask(this.ctx.taskId);
  }

  roomFor(extra = 1): number {
    return this.nodeCap() - this.nodeCount();
  }

  leafNodeIds(): string[] {
    return this.nodeIds().filter(
      (id) => id !== this.data.rootId && this.data.nodes[id]!.children.length === 0,
    );
  }

  subtreeIds(rootId: string): Set<string> {
    return collectSubtreeIds(this.data, rootId);
  }

  findParentEdge(childId: string): { parentId: string; edge: BodyEdge } | null {
    for (const [parentId, node] of Object.entries(this.data.nodes)) {
      const edge = node.children.find((e) => e.childNodeId === childId);
      if (edge) return { parentId, edge };
    }
    return null;
  }

  canRemove(victimId: string): boolean {
    if (victimId === this.data.rootId) return false;
    const subtree = this.subtreeIds(victimId);
    if (subtree.has(this.data.rootId)) return false;
    return this.nodeCount() - subtree.size >= 2;
  }

  private walkBias(): boolean {
    return this.ctx.taskId !== 'swim';
  }

  private pickLimbParent(): string {
    const leaves = this.leafNodeIds();
    const r = this.ctx.rng();
    if (r < 0.5 && leaves.length > 0) return pick(leaves, this.ctx.rng);
    if (r < 0.8) return this.data.rootId;
    return pick(this.nodeIds(), this.ctx.rng);
  }

  /** Attach one hinged limb to a parent node. */
  addLimb(walkBias = this.walkBias(), parentId?: string): boolean {
    if (this.roomFor() < 1) return false;
    const pid = parentId ?? this.pickLimbParent();
    const parent = this.data.nodes[pid];
    if (!parent) return false;

    const childId = uuid(this.ctx.rng);
    const child: BodyNode = {
      id: childId,
      shape: this.ctx.rng() < 0.5 ? 'box' : 'capsule',
      dimensions: [0.1 + this.ctx.rng() * 0.2, 0.2 + this.ctx.rng() * 0.35, 0.1 + this.ctx.rng() * 0.2],
      joint: {
        type: 'hinge',
        limits: [-1.0, 1.0],
        axis: walkBias
          ? walkSwingAxis(this.ctx.rng)
          : pick(
              [
                [1, 0, 0],
                [0, 0, 1],
                [0, 1, 0],
              ] as [number, number, number][],
              this.ctx.rng,
            ),
      },
      children: [],
      neurons: limbNeurons(this.ctx.rng, walkBias, this.ctx.rng() * Math.PI * 2),
    };
    this.data.nodes[childId] = child;
    parent.children.push({
      childNodeId: childId,
      transform: {
        position: attachOffset(parent, walkBias, this.ctx.rng),
        rotation: [0, 0, 0, 1],
      },
    });
    return true;
  }

  /** Append a hinged segment onto a leaf tip. */
  extendLimb(walkBias = this.walkBias()): boolean {
    if (this.roomFor() < 1) return false;
    const tips = this.leafNodeIds();
    if (tips.length === 0) return false;

    const tipId = pick(tips, this.ctx.rng);
    const tip = this.data.nodes[tipId]!;
    const segId = uuid(this.ctx.rng);
    const phase =
      tip.neurons.find((n) => n.kind === 'oscillator')?.phase ?? this.ctx.rng() * Math.PI * 2;
    const axis = tip.joint.axis
      ? ([...tip.joint.axis] as [number, number, number])
      : walkBias
        ? walkSwingAxis(this.ctx.rng)
        : ([1, 0, 0] as [number, number, number]);

    const seg: BodyNode = {
      id: segId,
      shape: 'capsule',
      dimensions: [
        Math.max(0.06, tip.dimensions[0] * 0.85),
        Math.max(0.12, tip.dimensions[1] * (0.7 + this.ctx.rng() * 0.3)),
        Math.max(0.06, tip.dimensions[2] * 0.85),
      ] as [number, number, number],
      joint: { type: 'hinge', limits: [-1.1, 0.5], axis },
      children: [],
      neurons: limbNeurons(this.ctx.rng, walkBias, phase + 0.35),
    };
    this.data.nodes[segId] = seg;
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
  addSegmentChain(walkBias = this.walkBias()): boolean {
    const room = this.roomFor();
    if (room < 2) return false;

    const chainLen = Math.min(room, 2 + (this.ctx.rng() < 0.5 ? 1 : 0));
    const tips = this.leafNodeIds();
    const startId =
      tips.length > 0 && this.ctx.rng() < 0.65 ? pick(tips, this.ctx.rng) : this.data.rootId;
    let parent = this.data.nodes[startId]!;
    const basePhase = this.ctx.rng() * Math.PI * 2;

    for (let i = 0; i < chainLen; i++) {
      const id = uuid(this.ctx.rng);
      const seg: BodyNode = {
        id,
        shape: 'capsule',
        dimensions: [
          0.08 + this.ctx.rng() * 0.05,
          0.16 + this.ctx.rng() * 0.1,
          0.08 + this.ctx.rng() * 0.05,
        ] as [number, number, number],
        joint: {
          type: 'hinge',
          limits: [-0.8, 0.8],
          axis: walkBias ? ([0, 1, 0] as [number, number, number]) : walkSwingAxis(this.ctx.rng),
        },
        children: [],
        neurons: limbNeurons(this.ctx.rng, walkBias, basePhase + i * 0.55),
      };
      this.data.nodes[id] = seg;
      const alongX = walkBias && startId !== this.data.rootId ? true : this.ctx.rng() < 0.5;
      parent.children.push({
        childNodeId: id,
        transform: {
          position: alongX
            ? ([-parent.dimensions[0] * 0.7 - parent.dimensions[1] * 0.3, 0, 0] as [
                number,
                number,
                number,
              ])
            : attachOffset(parent, walkBias, this.ctx.rng),
          rotation: [0, 0, 0, 1],
        },
      });
      parent = seg;
    }
    return true;
  }

  /** Thigh + shin chain — multi-joint appendage in one edit. */
  addTwoSegmentLeg(walkBias = this.walkBias()): boolean {
    if (this.roomFor() < 2) return false;

    const parentId =
      this.ctx.rng() < 0.7 ? this.data.rootId : pick(this.nodeIds(), this.ctx.rng);
    const parent = this.data.nodes[parentId]!;
    const thighId = uuid(this.ctx.rng);
    const shinId = uuid(this.ctx.rng);
    const axis: [number, number, number] = walkBias
      ? walkSwingAxis(this.ctx.rng)
      : pick(
          [
            [1, 0, 0],
            [0, 0, 1],
          ] as [number, number, number][],
          this.ctx.rng,
        );
    const phase = this.ctx.rng() * Math.PI * 2;

    const thigh: BodyNode = {
      id: thighId,
      shape: 'capsule',
      dimensions: [
        0.1 + this.ctx.rng() * 0.08,
        0.22 + this.ctx.rng() * 0.18,
        0.1 + this.ctx.rng() * 0.08,
      ] as [number, number, number],
      joint: { type: 'hinge', limits: [-1.0, 1.0], axis },
      children: [],
      neurons: limbNeurons(this.ctx.rng, walkBias, phase),
    };
    const shin: BodyNode = {
      id: shinId,
      shape: 'capsule',
      dimensions: [
        0.08 + this.ctx.rng() * 0.06,
        0.2 + this.ctx.rng() * 0.16,
        0.08 + this.ctx.rng() * 0.06,
      ] as [number, number, number],
      joint: { type: 'hinge', limits: [-1.1, 0.4], axis },
      children: [],
      neurons: limbNeurons(this.ctx.rng, walkBias, phase + Math.PI * 0.35),
    };
    this.data.nodes[thighId] = thigh;
    this.data.nodes[shinId] = shin;
    parent.children.push({
      childNodeId: thighId,
      transform: {
        position: attachOffset(parent, walkBias, this.ctx.rng),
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
    return true;
  }

  /** Mirror a limb subtree across the sagittal plane with antiphase oscillators. */
  mirrorLimb(): boolean {
    const attached = this.nodeIds().filter((id) => id !== this.data.rootId);
    const rootChildIds = this.data.nodes[this.data.rootId]!.children.map((e) => e.childNodeId);
    const candidates = rootChildIds.length > 0 ? rootChildIds : attached;
    if (candidates.length === 0) return false;

    const sourceId = pick(candidates, this.ctx.rng);
    const link = this.findParentEdge(sourceId);
    if (!link) return false;

    const subtree = this.subtreeIds(sourceId);
    if (this.nodeCount() + subtree.size > this.nodeCap()) return false;

    const idMap = new Map<string, string>();
    for (const oldId of subtree) idMap.set(oldId, uuid(this.ctx.rng));

    for (const oldId of subtree) {
      const src = this.data.nodes[oldId]!;
      const newId = idMap.get(oldId)!;
      const neurons = src.neurons.map((n) => {
        const copy = { ...n };
        if (copy.phase !== undefined) copy.phase = (copy.phase + Math.PI) % (Math.PI * 2);
        return copy;
      });
      this.data.nodes[newId] = {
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
    if (Math.abs(mirroredPos[2]) < 0.04) {
      mirroredPos[2] = mirroredPos[2] <= 0 ? -0.18 : 0.18;
    }

    this.data.nodes[link.parentId]!.children.push({
      childNodeId: idMap.get(sourceId)!,
      transform: {
        position: mirroredPos,
        rotation: [...link.edge.transform.rotation] as [number, number, number, number],
      },
      reflection: true,
    });
    return true;
  }

  /** Remove a subtree and detach all incoming edges. */
  removeSubtree(victimId: string): boolean {
    if (!this.canRemove(victimId)) return false;
    const subtree = this.subtreeIds(victimId);
    for (const node of Object.values(this.data.nodes)) {
      node.children = node.children.filter((e) => !subtree.has(e.childNodeId));
    }
    for (const id of subtree) delete this.data.nodes[id];
    return true;
  }

  /**
   * Splice a donor subtree onto this graph at attachPointId.
   * Replaces the host subtree rooted at attachPointId with a remapped copy of the donor.
   */
  graftSubtree(
    donor: DirectGraphData,
    attachPointId: string,
    donorRootId: string,
  ): boolean {
    const donorSubtree = collectSubtreeIds(donor, donorRootId);
    const idMap = new Map<string, string>();
    for (const oldId of donorSubtree) idMap.set(oldId, uuid(this.ctx.rng));

    const oldSubtree = this.subtreeIds(attachPointId);
    let parentId: string | null = null;
    let replacedEdge: BodyEdge | undefined;
    for (const [nid, node] of Object.entries(this.data.nodes)) {
      const edge = node.children.find((e) => e.childNodeId === attachPointId);
      if (edge) {
        parentId = nid;
        replacedEdge = structuredClone(edge);
        break;
      }
    }

    for (const id of oldSubtree) {
      if (id !== this.data.rootId) delete this.data.nodes[id];
    }
    for (const node of Object.values(this.data.nodes)) {
      node.children = node.children.filter((e) => !oldSubtree.has(e.childNodeId));
    }

    for (const oldId of donorSubtree) {
      const src = donor.nodes[oldId]!;
      const newId = idMap.get(oldId)!;
      this.data.nodes[newId] = {
        ...structuredClone(src),
        id: newId,
        children: src.children
          .filter((e) => donorSubtree.has(e.childNodeId))
          .map((e) => ({
            ...structuredClone(e),
            childNodeId: idMap.get(e.childNodeId)!,
          })),
      };
    }

    const newRoot = idMap.get(donorRootId)!;
    if (parentId && this.data.nodes[parentId]) {
      this.data.nodes[parentId]!.children.push({
        childNodeId: newRoot,
        transform: replacedEdge?.transform ?? {
          position: [0, -0.25, 0],
          rotation: [0, 0, 0, 1],
        },
        reflection: replacedEdge?.reflection,
      });
    } else {
      this.data.nodes[this.data.rootId]!.children.push({
        childNodeId: newRoot,
        transform: { position: [0, -0.3, 0], rotation: [0, 0, 0, 1] },
      });
    }
    return true;
  }

  /**
   * Rebuild a body plan from LLM-parsed nodes, preserving parent edge transforms
   * when the LLM omits explicit positions.
   */
  static rebuildFromLLM(
    base: DirectGraphData,
    parsedNodes: LLMBodyNode[],
    rootId: string,
    taskId?: string,
  ): DirectGraphData {
    const edgeMap = buildEdgeTransformMap(base.nodes);
    const nodes: Record<string, BodyNode> = {};

    for (const n of parsedNodes) {
      const existing = base.nodes[n.id];
      nodes[n.id] = {
        id: n.id,
        shape: n.shape,
        dimensions: n.dimensions,
        joint: {
          type: n.joint.type,
          limits: n.joint.limits,
          axis: n.joint.axis ?? existing?.joint.axis ?? [0, 0, 1],
        },
        children: [],
        neurons:
          n.neurons?.map((x) => ({
            kind: x.kind,
            frequency: x.frequency,
            phase: x.phase,
            amplitude: x.amplitude,
            weight: x.weight,
            dutyCycle: 'dutyCycle' in x ? (x as { dutyCycle?: number }).dutyCycle : undefined,
          })) ??
          existing?.neurons ?? [
            { kind: 'oscillator', frequency: 1, phase: 0, amplitude: 0.5, dutyCycle: 0.55 },
            { kind: 'motor', weight: 0.7 },
          ],
      };
    }

    for (const n of parsedNodes) {
      const node = nodes[n.id]!;
      let newChildIndex = 0;
      for (const ref of n.children) {
        const childId = childIdOf(ref);
        if (!nodes[childId]) continue;
        const key = `${n.id}:${childId}`;
        const fromLlm = transformFromChildRef(ref);
        const prev = edgeMap.get(key);
        const transform = fromLlm ?? prev?.transform ?? defaultEdgeTransform(newChildIndex++, taskId);
        node.children.push({
          childNodeId: childId,
          transform: {
            position: [...transform.position] as [number, number, number],
            rotation: [...transform.rotation] as [number, number, number, number],
          },
          reflection: prev?.reflection,
        });
      }
    }

    if (!nodes[rootId]) {
      throw new Error('LLM edit rootId missing from nodes');
    }

    return { rootId, nodes };
  }
}
