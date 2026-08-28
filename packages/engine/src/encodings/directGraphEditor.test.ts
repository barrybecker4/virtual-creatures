import { describe, expect, it } from 'vitest';
import {
  asDirectGraph,
  createSeedQuadruped,
  DirectGraphEditor,
  listNodeIds,
  nodeCapForTask,
} from '../encodings/directGraph.js';
import { createRng } from '../util/rng.js';
import type { BodyNode, DirectGraphData } from '../types.js';

function editor(data: DirectGraphData, taskId = 'walk', seed = 1): DirectGraphEditor {
  return DirectGraphEditor.open(data, { rng: createRng(seed), taskId });
}

function minimalGraph(): DirectGraphData {
  const root: BodyNode = {
    id: 'root',
    shape: 'box',
    dimensions: [0.4, 0.3, 0.4],
    joint: { type: 'fixed', limits: [-0.8, 0.8], axis: [0, 0, 1] },
    children: [],
    neurons: [],
  };
  return { rootId: 'root', nodes: { root } };
}

describe('DirectGraphEditor', () => {
  it('enforces node caps by task', () => {
    expect(nodeCapForTask('walk')).toBe(28);
    expect(nodeCapForTask('swim')).toBe(16);
  });

  it('addLimb respects node cap', () => {
    const data = minimalGraph();
    const ed = editor(data, 'swim');
    for (let i = 0; i < 20; i++) ed.addLimb(false);
    expect(ed.nodeCount()).toBeLessThanOrEqual(16);
  });

  it('removeSubtree refuses root and keeps at least two nodes', () => {
    const g = createSeedQuadruped(createRng(1));
    const data = asDirectGraph(g);
    const ed = editor(data);
    const limb = data.nodes[data.rootId]!.children[0]!.childNodeId;

    expect(ed.removeSubtree(data.rootId)).toBe(false);
    expect(ed.removeSubtree(limb)).toBe(true);
    expect(ed.nodeCount()).toBeGreaterThanOrEqual(2);
  });

  it('mirrorLimb adds a reflected copy of one limb subtree', () => {
    const g = createSeedQuadruped(createRng(2));
    const data = asDirectGraph(g);
    const before = listNodeIds(data).length;
    const ed = editor(data);
    expect(ed.mirrorLimb()).toBe(true);
    expect(ed.nodeCount()).toBeGreaterThan(before);
    expect(ed.nodeCount()).toBeLessThanOrEqual(before * 2);
  });

  it('graftSubtree preserves replaced edge transform', () => {
    const hostData = minimalGraph();
    const limb: BodyNode = {
      id: 'limb',
      shape: 'capsule',
      dimensions: [0.1, 0.3, 0.1],
      joint: { type: 'hinge', limits: [-1, 1], axis: [1, 0, 0] },
      children: [],
      neurons: [],
    };
    hostData.nodes.limb = limb;
    hostData.nodes.root!.children.push({
      childNodeId: 'limb',
      transform: { position: [0.2, -0.35, 0.15], rotation: [0, 0, 0, 1] },
    });
    const savedTransform = structuredClone(hostData.nodes.root!.children[0]!.transform);

    const donorData = minimalGraph();
    const donorLimb: BodyNode = {
      id: 'donor',
      shape: 'box',
      dimensions: [0.15, 0.15, 0.15],
      joint: { type: 'hinge', limits: [-0.8, 0.8], axis: [0, 0, 1] },
      children: [],
      neurons: [],
    };
    donorData.nodes.donor = donorLimb;
    donorData.nodes.root!.children.push({
      childNodeId: 'donor',
      transform: { position: [0, -0.2, 0], rotation: [0, 0, 0, 1] },
    });

    const ed = editor(hostData, 'walk', 5);
    ed.graftSubtree(donorData, 'limb', 'donor');

    const edge = ed.data.nodes.root!.children[0];
    expect(edge!.childNodeId).not.toBe('limb');
    expect(edge!.transform.position).toEqual(savedTransform.position);
  });

  it('rebuildFromLLM preserves parent edge when LLM omits position', () => {
    const g = createSeedQuadruped(createRng(6));
    const base = asDirectGraph(g);
    const rootId = base.rootId;
    const childId = base.nodes[rootId]!.children[0]!.childNodeId;
    const savedPos = base.nodes[rootId]!.children[0]!.transform.position;

    const parsed = Object.values(base.nodes).map((n) => ({
      id: n.id,
      shape: n.shape,
      dimensions: n.dimensions,
      joint: { type: n.joint.type, limits: n.joint.limits, axis: n.joint.axis },
      children: n.children.map((c) => c.childNodeId),
      neurons: n.neurons,
    }));

    const rebuilt = DirectGraphEditor.rebuildFromLLM(base, parsed, rootId, 'walk');
    const edge = rebuilt.nodes[rootId]!.children.find((e) => e.childNodeId === childId);
    expect(edge!.transform.position).toEqual(savedPos);
  });

  it('rebuildFromLLM rejects swim edits over the 16-node cap', () => {
    const base = minimalGraph();
    const parsed = Array.from({ length: 17 }, (_, i) => ({
      id: i === 0 ? 'root' : `n${i}`,
      shape: 'box' as const,
      dimensions: [0.1, 0.1, 0.1] as [number, number, number],
      joint: { type: 'hinge' as const, limits: [-1, 1] as [number, number], axis: [0, 0, 1] as [number, number, number] },
      children: i === 0 ? Array.from({ length: 16 }, (_, j) => `n${j + 1}`) : [],
      neurons: [],
    }));
    expect(() => DirectGraphEditor.rebuildFromLLM(base, parsed, 'root', 'swim')).toThrow(
      /cap is 16/,
    );
  });

  it('rebuildFromLLM assigns distinct swim attach slots when LLM omits positions', () => {
    const base = minimalGraph();
    const parsed = [
      {
        id: 'root',
        shape: 'box' as const,
        dimensions: [0.4, 0.2, 0.3] as [number, number, number],
        joint: { type: 'fixed' as const, limits: [-1, 1] as [number, number] },
        children: ['a', 'b'],
        neurons: [],
      },
      {
        id: 'a',
        shape: 'box' as const,
        dimensions: [0.2, 0.05, 0.15] as [number, number, number],
        joint: { type: 'hinge' as const, limits: [-1, 1] as [number, number], axis: [1, 0, 0] as [number, number, number] },
        children: [],
        neurons: [],
      },
      {
        id: 'b',
        shape: 'box' as const,
        dimensions: [0.2, 0.05, 0.15] as [number, number, number],
        joint: { type: 'hinge' as const, limits: [-1, 1] as [number, number], axis: [1, 0, 0] as [number, number, number] },
        children: [],
        neurons: [],
      },
    ];
    const rebuilt = DirectGraphEditor.rebuildFromLLM(base, parsed, 'root', 'swim');
    const edges = rebuilt.nodes.root!.children;
    expect(edges).toHaveLength(2);
    expect(edges[0]!.transform.position).not.toEqual(edges[1]!.transform.position);
  });

  it('extendLimb and addTwoSegmentLeg increase node count', () => {
    const data = minimalGraph();
    const ed = editor(data);
    expect(ed.addTwoSegmentLeg(true)).toBe(true);
    expect(ed.nodeCount()).toBe(3);

    const quad = asDirectGraph(createSeedQuadruped(createRng(7)));
    const ext = editor(quad);
    const before = ext.nodeCount();
    expect(ext.extendLimb(true)).toBe(true);
    expect(ext.nodeCount()).toBe(before + 1);
  });
});
