import type { BodyNode, Genotype } from '../../types.js';
import { DirectGraphBuilder, defaultNeurons, gatedWalkNeurons } from './builder.js';
import { MorphologySeed, type AssembledGraph, type TaskSeedBank } from './morphologySeed.js';

export type WalkSeedKind = 'biped' | 'quad' | 'crawler';

const WALK_SEEDS: WalkSeedKind[] = ['biped', 'quad', 'crawler'];

/** Minimal biped: torso + two thigh/foot chains, antiphase oscillators. */
export class BipedWalkSeed extends MorphologySeed {
  readonly template = 'walk-biped';

  assemble(b: DirectGraphBuilder): AssembledGraph {
    const torsoId = b.id();
    const legLId = b.id();
    const legRId = b.id();
    const footLId = b.id();
    const footRId = b.id();
    const phaseL = b.rng() * Math.PI * 2;

    const nodes: Record<string, BodyNode> = {
      [torsoId]: b.node(torsoId, 'box', [0.4, 0.6, 0.3], 'fixed', defaultNeurons(b.rng)),
      [legLId]: b.node(legLId, 'capsule', [0.12, 0.45, 0.12], 'hinge', gatedWalkNeurons(b.rng, phaseL)),
      [legRId]: b.node(
        legRId,
        'capsule',
        [0.12, 0.45, 0.12],
        'hinge',
        gatedWalkNeurons(b.rng, phaseL + Math.PI),
      ),
      [footLId]: b.node(footLId, 'box', [0.2, 0.08, 0.28], 'hinge', gatedWalkNeurons(b.rng, phaseL)),
      [footRId]: b.node(
        footRId,
        'box',
        [0.2, 0.08, 0.28],
        'hinge',
        gatedWalkNeurons(b.rng, phaseL + Math.PI),
      ),
    };

    b.attach(nodes, torsoId, legLId, [-0.18, -0.35, 0]);
    b.attach(nodes, torsoId, legRId, [0.18, -0.35, 0], true);
    b.attach(nodes, legLId, footLId, [0, -0.28, 0.05]);
    b.attach(nodes, legRId, footRId, [0, -0.28, 0.05]);
    return { rootId: torsoId, nodes };
  }
}

/** Four stance legs with a 90°-staggered gait phase. */
export class QuadrupedWalkSeed extends MorphologySeed {
  readonly template = 'walk-quad';

  assemble(b: DirectGraphBuilder): AssembledGraph {
    const torsoId = b.id();
    const fl = b.id();
    const fr = b.id();
    const bl = b.id();
    const br = b.id();
    const base = b.rng() * Math.PI * 2;

    const nodes: Record<string, BodyNode> = {
      [torsoId]: b.node(torsoId, 'box', [0.55, 0.22, 0.32], 'fixed', defaultNeurons(b.rng)),
      [fl]: b.node(fl, 'capsule', [0.1, 0.38, 0.1], 'hinge', gatedWalkNeurons(b.rng, base)),
      [fr]: b.node(fr, 'capsule', [0.1, 0.38, 0.1], 'hinge', gatedWalkNeurons(b.rng, base + Math.PI)),
      [bl]: b.node(
        bl,
        'capsule',
        [0.1, 0.38, 0.1],
        'hinge',
        gatedWalkNeurons(b.rng, base + Math.PI * 0.5),
      ),
      [br]: b.node(
        br,
        'capsule',
        [0.1, 0.38, 0.1],
        'hinge',
        gatedWalkNeurons(b.rng, base + Math.PI * 1.5),
      ),
    };

    b.attach(nodes, torsoId, fl, [0.18, -0.2, 0.12]);
    b.attach(nodes, torsoId, fr, [0.18, -0.2, -0.12], true);
    b.attach(nodes, torsoId, bl, [-0.18, -0.2, 0.12]);
    b.attach(nodes, torsoId, br, [-0.18, -0.2, -0.12], true);
    return { rootId: torsoId, nodes };
  }
}

/** Low torso with lateral swinging limbs. */
export class CrawlerWalkSeed extends MorphologySeed {
  readonly template = 'walk-crawler';

  assemble(b: DirectGraphBuilder): AssembledGraph {
    const torsoId = b.id();
    const l1 = b.id();
    const r1 = b.id();
    const l2 = b.id();
    const r2 = b.id();
    const base = b.rng() * Math.PI * 2;

    const nodes: Record<string, BodyNode> = {
      [torsoId]: b.node(torsoId, 'box', [0.5, 0.12, 0.28], 'fixed', defaultNeurons(b.rng)),
      [l1]: b.node(l1, 'capsule', [0.08, 0.28, 0.08], 'hinge', gatedWalkNeurons(b.rng, base)),
      [r1]: b.node(r1, 'capsule', [0.08, 0.28, 0.08], 'hinge', gatedWalkNeurons(b.rng, base + Math.PI)),
      [l2]: b.node(l2, 'capsule', [0.08, 0.28, 0.08], 'hinge', gatedWalkNeurons(b.rng, base + 0.8)),
      [r2]: b.node(
        r2,
        'capsule',
        [0.08, 0.28, 0.08],
        'hinge',
        gatedWalkNeurons(b.rng, base + Math.PI + 0.8),
      ),
    };

    for (const id of [l1, r1, l2, r2]) {
      nodes[id]!.joint.axis = [0, 0, 1];
      nodes[id]!.joint.limits = [-0.9, 0.9];
    }

    b.attach(nodes, torsoId, l1, [0.12, -0.02, 0.2]);
    b.attach(nodes, torsoId, r1, [0.12, -0.02, -0.2], true);
    b.attach(nodes, torsoId, l2, [-0.12, -0.02, 0.2]);
    b.attach(nodes, torsoId, r2, [-0.12, -0.02, -0.2], true);
    return { rootId: torsoId, nodes };
  }
}

export class WalkSeedBank implements TaskSeedBank {
  readonly taskId = 'walk';

  create(rng: () => number, generation = 0, kind?: string): Genotype {
    const k = (kind as WalkSeedKind | undefined) ?? WALK_SEEDS[Math.floor(rng() * WALK_SEEDS.length)]!;
    return walkSeed(k).create(rng, generation);
  }
}

export function walkSeed(kind: WalkSeedKind): MorphologySeed {
  switch (kind) {
    case 'quad':
      return new QuadrupedWalkSeed();
    case 'crawler':
      return new CrawlerWalkSeed();
    default:
      return new BipedWalkSeed();
  }
}

export const walkSeedBank = new WalkSeedBank();

export function createSeedWalker(rng: () => number, generation = 0) {
  return new BipedWalkSeed().create(rng, generation);
}

export function createSeedQuadruped(rng: () => number, generation = 0) {
  return new QuadrupedWalkSeed().create(rng, generation);
}

export function createSeedCrawler(rng: () => number, generation = 0) {
  return new CrawlerWalkSeed().create(rng, generation);
}

export function createWalkSeed(rng: () => number, generation = 0, kind?: WalkSeedKind) {
  return walkSeedBank.create(rng, generation, kind);
}
