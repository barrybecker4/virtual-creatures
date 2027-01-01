import type { LLMBodyNode, LLMChildRef } from '@vc/shared';
import {
  anteriorChainOffset,
  defaultEdgeTransform,
  distalExtensionOffset,
  GRAFT_ATTACH_OFFSET,
  GRAFT_ROOT_ATTACH_OFFSET,
  hingeOffsetInParent,
  mirrorAttachPosition,
  suggestRandomAttachOffset,
} from '../kinematics/bodyKinematics.js';
import type { BodyEdge, BodyNode, DirectGraphData, NeuronSpec } from '../types.js';
import { pick, uuid } from '../util/rng.js';
import { cloneDirectGraphData, collectSubtreeIds, listNodeIds } from './directGraphOps.js';
import { linkedDrive, linkRhythm, newDrive } from './rhythmGenes.js';

export { cloneDirectGraphData, collectSubtreeIds, listNodeIds } from './directGraphOps.js';
export { defaultEdgeTransform } from '../kinematics/bodyKinematics.js';

/** Context for stochastic topology edits (mutation, crossover). */
export interface DirectGraphEditorContext {
  rng: () => number;
  taskId?: string;
}

/** Sibling limbs hinged closer than this (metres) would sit on top of each other. */
const MIN_HINGE_SPACING = 0.05;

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

  /**
   * Neurons for a new joint. On a body with a linked rhythm it moves like its neighbour `like`
   * at the given `delay`; otherwise it gets its own oscillator starting at `phase`.
   */
  private drive(walkBias: boolean, phase: number, delay: () => number, like?: BodyNode): NeuronSpec[] {
    if (!this.data.rhythm) return limbNeurons(this.ctx.rng, walkBias, phase);
    return [newDrive(this.data, delay(), like && linkedDrive(like))];
  }

  /** In step with the body or opposite to it, roughly: where a new limb starts out. */
  private limbDelay(): number {
    return (this.ctx.rng() < 0.5 ? 0 : Math.PI) + (this.ctx.rng() - 0.5) * 0.6;
  }

  /** Delay that carries on the wave already running down the limb that ends in `tip`. */
  private chainDelay(tip: BodyNode): number {
    const parent = this.findParentEdge(tip.id)?.parentId;
    const own = linkedDrive(tip)?.delay;
    return parent !== undefined && parent !== this.data.rootId && own !== undefined
      ? own
      : 0.3 + this.ctx.rng() * 0.7;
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
      neurons: this.drive(walkBias, this.ctx.rng() * Math.PI * 2, () => this.limbDelay(), parent),
    };
    this.data.nodes[childId] = child;
    parent.children.push({
      childNodeId: childId,
      transform: {
        position: suggestRandomAttachOffset(parent, walkBias, this.ctx.rng),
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
      neurons: this.drive(walkBias, phase + 0.35, () => this.chainDelay(tip), tip),
    };
    this.data.nodes[segId] = seg;
    tip.children.push({
      childNodeId: segId,
      transform: {
        position: distalExtensionOffset(tip.dimensions),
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
          axis: walkBias ? ([1, 0, 0] as [number, number, number]) : walkSwingAxis(this.ctx.rng),
        },
        children: [],
        neurons: this.drive(
          walkBias,
          basePhase + i * 0.55,
          () => (parent.id === this.data.rootId ? this.limbDelay() : this.chainDelay(parent)),
          parent,
        ),
      };
      this.data.nodes[id] = seg;
      const alongBody = walkBias && startId !== this.data.rootId ? true : this.ctx.rng() < 0.5;
      parent.children.push({
        childNodeId: id,
        transform: {
          // Off the root's back, but tip to tail along a limb (its distal end is -Y)
          position: alongBody
            ? parent.id === this.data.rootId
              ? anteriorChainOffset(parent.dimensions)
              : distalExtensionOffset(parent.dimensions)
            : suggestRandomAttachOffset(parent, walkBias, this.ctx.rng),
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
      neurons: this.drive(walkBias, phase, () => this.limbDelay(), parent),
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
      neurons: this.drive(walkBias, phase + Math.PI * 0.35, () => Math.PI * 0.35, parent),
    };
    this.data.nodes[thighId] = thigh;
    this.data.nodes[shinId] = shin;
    parent.children.push({
      childNodeId: thighId,
      transform: {
        position: suggestRandomAttachOffset(parent, walkBias, this.ctx.rng),
        rotation: [0, 0, 0, 1],
      },
    });
    thigh.children.push({
      childNodeId: shinId,
      transform: {
        position: distalExtensionOffset(thigh.dimensions),
        rotation: [0, 0, 0, 1],
      },
    });
    return true;
  }

  /** True when the mirrored copy of this limb would land on a limb its parent already has. */
  private mirrorSlotTaken(limbId: string): boolean {
    const link = this.findParentEdge(limbId);
    if (!link) return true;
    const parent = this.data.nodes[link.parentId]!;
    const slot = hingeOffsetInParent(
      mirrorAttachPosition(link.edge.transform.position),
      true,
      parent.dimensions,
    );
    return parent.children.some((e) => {
      const hinge = hingeOffsetInParent(e.transform.position, e.reflection, parent.dimensions);
      return (
        Math.hypot(hinge[0] - slot[0], hinge[1] - slot[1], hinge[2] - slot[2]) < MIN_HINGE_SPACING
      );
    });
  }

  /**
   * Mirror a limb subtree across the sagittal plane with antiphase oscillators. With a linked
   * rhythm the copy moves opposite to the original or, less often, together with it.
   * Limbs that already have a counterpart are skipped; returns false if none is left.
   */
  mirrorLimb(): boolean {
    const attached = this.nodeIds().filter((id) => id !== this.data.rootId);
    const rootChildIds = this.data.nodes[this.data.rootId]!.children.map((e) => e.childNodeId);
    const candidates = (rootChildIds.length > 0 ? rootChildIds : attached).filter(
      (id) => !this.mirrorSlotTaken(id),
    );
    if (candidates.length === 0) return false;

    const sourceId = pick(candidates, this.ctx.rng);
    const link = this.findParentEdge(sourceId);
    if (!link) return false;

    const subtree = this.subtreeIds(sourceId);
    if (this.nodeCount() + subtree.size > this.nodeCap()) return false;

    const idMap = new Map<string, string>();
    for (const oldId of subtree) idMap.set(oldId, uuid(this.ctx.rng));
    const sideOffset = this.data.rhythm && this.ctx.rng() < 0.3 ? 0 : Math.PI;

    for (const oldId of subtree) {
      const src = this.data.nodes[oldId]!;
      const newId = idMap.get(oldId)!;
      const neurons = src.neurons.map((n) => {
        const copy = { ...n };
        if (copy.phase !== undefined) copy.phase = (copy.phase + Math.PI) % (Math.PI * 2);
        // Joints further out trail this one, so shifting it alone moves the whole limb in time
        if (copy.kind === 'linked' && oldId === sourceId) {
          copy.delay = ((copy.delay ?? 0) + sideOffset) % (Math.PI * 2);
        }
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

    const mirroredPos = mirrorAttachPosition(link.edge.transform.position);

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
    // A limb can only join a shared beat if both creatures keep time the same way
    if (this.data.rhythm || donor.rhythm) {
      const sensing = !!(this.data.rhythm?.sensing || donor.rhythm?.sensing);
      donor = cloneDirectGraphData(donor);
      linkRhythm(donor, sensing);
      linkRhythm(this.data, sensing);
    }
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
          position: [...GRAFT_ATTACH_OFFSET],
          rotation: [0, 0, 0, 1],
        },
        reflection: replacedEdge?.reflection,
      });
    } else {
      this.data.nodes[this.data.rootId]!.children.push({
        childNodeId: newRoot,
        transform: { position: [...GRAFT_ROOT_ATTACH_OFFSET], rotation: [0, 0, 0, 1] },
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
    beat?: number,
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
          n.neurons?.map((x) => ({ ...x })) ??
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

    const nodeCount = Object.keys(nodes).length;
    const cap = nodeCapForTask(taskId);
    if (nodeCount > cap) {
      throw new Error(`LLM edit has ${nodeCount} nodes; ${taskId ?? 'task'} cap is ${cap}`);
    }

    const data: DirectGraphData = { rootId, nodes };
    if (base.rhythm) {
      data.rhythm = { ...base.rhythm, frequency: beat ?? base.rhythm.frequency };
      // Joints the model gave their own oscillator join the shared beat
      linkRhythm(data, false);
    }
    return data;
  }
}
