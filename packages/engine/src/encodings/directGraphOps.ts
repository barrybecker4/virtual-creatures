import type { DirectGraphData, Genotype } from '../types.js';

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
