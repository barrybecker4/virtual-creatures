import type { BodyNode } from '../../types.js';
import { asDirectGraph, listNodeIds } from '../directGraphOps.js';
import { DirectGraphBuilder, defaultNeurons, paddleNeurons } from './builder.js';
import { MorphologySeed, type AssembledGraph, type TaskSeedBank } from './morphologySeed.js';

export type SwimSeedKind = 'finned' | 'tail' | 'dual-paddle' | 'asym';

const SWIM_SEEDS: SwimSeedKind[] = ['finned', 'tail', 'dual-paddle', 'asym'];

// Fin and tail dimensions are [chord, length away from the body, thickness]: a limb's
// local Y points out from its attachment.

/** Horizontal torso, vertical tail paddle, and two side fins — a drag-based swimmer. */
export class FinnedSwimSeed extends MorphologySeed {
  readonly template = 'swim-finned';

  assemble(b: DirectGraphBuilder): AssembledGraph {
    const torsoId = b.id();
    const tailId = b.id();
    const finLId = b.id();
    const finRId = b.id();

    const torso = b.node(torsoId, 'box', [0.72, 0.16, 0.22], 'fixed', defaultNeurons(b.rng));
    const tail = b.node(
      tailId,
      'box',
      [0.36, 0.39, 0.08],
      'hinge',
      paddleNeurons(b.rng, 0, 0.9 + b.rng() * 0.2, 0.55 + b.rng() * 0.15),
    );
    tail.joint.axis = [1, 0, 0]; // vertical once laid along -X: side-to-side sweep
    tail.joint.limits = [-1.0, 1.0];

    const finL = b.node(
      finLId,
      'box',
      [0.32, 0.23, 0.05],
      'hinge',
      paddleNeurons(b.rng, 0, 0.75 + b.rng() * 0.2, 0.55 + b.rng() * 0.15),
    );
    finL.joint.axis = [1, 0, 0];
    finL.joint.limits = [-0.7, 0.7];

    const finR = b.node(
      finRId,
      'box',
      [0.32, 0.23, 0.05],
      'hinge',
      paddleNeurons(b.rng, Math.PI, 0.75 + b.rng() * 0.2, 0.55 + b.rng() * 0.15),
    );
    finR.joint.axis = [1, 0, 0];
    finR.joint.limits = [-0.7, 0.7];

    const nodes: Record<string, BodyNode> = {
      [torsoId]: torso,
      [tailId]: tail,
      [finLId]: finL,
      [finRId]: finR,
    };

    b.attach(nodes, torsoId, tailId, [-0.4, 0, 0]);
    b.attach(nodes, torsoId, finLId, [0, 0, 0.14]);
    b.attach(nodes, torsoId, finRId, [0, 0, -0.14]);
    return { rootId: torsoId, nodes };
  }
}

/** Tail-driven swimmer without side fins. */
export class TailSwimSeed extends MorphologySeed {
  readonly template = 'swim-tail';

  assemble(b: DirectGraphBuilder): AssembledGraph {
    const torsoId = b.id();
    const midId = b.id();
    const tipId = b.id();

    const torso = b.node(torsoId, 'box', [0.55, 0.18, 0.2], 'fixed', defaultNeurons(b.rng));
    const mid = b.node(
      midId,
      'box',
      [0.28, 0.35, 0.08],
      'hinge',
      paddleNeurons(b.rng, 0, 0.85 + b.rng() * 0.25, 0.55 + b.rng() * 0.12),
    );
    mid.joint.axis = [1, 0, 0];
    mid.joint.limits = [-1.1, 1.1];
    const tip = b.node(
      tipId,
      'box',
      [0.32, 0.34, 0.06],
      'hinge',
      paddleNeurons(b.rng, Math.PI * 0.35, 0.9 + b.rng() * 0.2, 0.5 + b.rng() * 0.15),
    );
    tip.joint.axis = [1, 0, 0];
    tip.joint.limits = [-1.0, 1.0];

    const nodes: Record<string, BodyNode> = {
      [torsoId]: torso,
      [midId]: mid,
      [tipId]: tip,
    };
    b.attach(nodes, torsoId, midId, [-0.35, 0, 0]);
    b.attach(nodes, midId, tipId, [0, -0.28, 0]);
    return { rootId: torsoId, nodes };
  }
}

/** Dual side paddles, no tall vertical tail. */
export class DualPaddleSwimSeed extends MorphologySeed {
  readonly template = 'swim-dual-paddle';

  assemble(b: DirectGraphBuilder): AssembledGraph {
    const torsoId = b.id();
    const padLId = b.id();
    const padRId = b.id();

    const torso = b.node(torsoId, 'box', [0.6, 0.14, 0.28], 'fixed', defaultNeurons(b.rng));
    const padL = b.node(
      padLId,
      'box',
      [0.38, 0.25, 0.04],
      'hinge',
      paddleNeurons(b.rng, 0, 0.7 + b.rng() * 0.25, 0.5 + b.rng() * 0.15),
    );
    padL.joint.axis = [1, 0, 0];
    padL.joint.limits = [-0.85, 0.85];
    const padR = b.node(
      padRId,
      'box',
      [0.38, 0.25, 0.04],
      'hinge',
      paddleNeurons(b.rng, Math.PI, 0.7 + b.rng() * 0.25, 0.5 + b.rng() * 0.15),
    );
    padR.joint.axis = [1, 0, 0];
    padR.joint.limits = [-0.85, 0.85];

    const nodes: Record<string, BodyNode> = {
      [torsoId]: torso,
      [padLId]: padL,
      [padRId]: padR,
    };
    b.attach(nodes, torsoId, padLId, [0, 0, 0.18]);
    b.attach(nodes, torsoId, padRId, [0, 0, -0.18], true);
    return { rootId: torsoId, nodes };
  }
}

/** Asymmetric phase between left/right fins for roll/yaw variety. */
export class AsymSwimSeed extends MorphologySeed {
  readonly template = 'swim-asym';

  create(rng: () => number, generation = 0) {
    const g = new FinnedSwimSeed().create(rng, generation);
    const data = asDirectGraph(g);
    const ids = listNodeIds(data).filter((id) => id !== data.rootId);
    if (ids.length >= 2) {
      const a = data.nodes[ids[0]!]!;
      const b = data.nodes[ids[1]!]!;
      if (a.neurons[0]) a.neurons[0].phase = 0.2;
      if (b.neurons[0]) b.neurons[0].phase = Math.PI * 0.65;
      if (a.neurons[0]) a.neurons[0].dutyCycle = 0.45 + rng() * 0.15;
      if (b.neurons[0]) b.neurons[0].dutyCycle = 0.6 + rng() * 0.1;
    }
    g.metadata = { ...g.metadata, seedTemplate: this.template };
    return g;
  }

  assemble(b: DirectGraphBuilder): AssembledGraph {
    return new FinnedSwimSeed().assemble(b);
  }
}

export class SwimSeedBank implements TaskSeedBank {
  readonly taskId = 'swim';

  create(rng: () => number, generation = 0, kind?: string) {
    const k = (kind as SwimSeedKind | undefined) ?? SWIM_SEEDS[Math.floor(rng() * SWIM_SEEDS.length)]!;
    return swimSeed(k).create(rng, generation);
  }
}

export function swimSeed(kind: SwimSeedKind): MorphologySeed {
  switch (kind) {
    case 'tail':
      return new TailSwimSeed();
    case 'dual-paddle':
      return new DualPaddleSwimSeed();
    case 'asym':
      return new AsymSwimSeed();
    default:
      return new FinnedSwimSeed();
  }
}

export const swimSeedBank = new SwimSeedBank();

export function createSeedSwimmer(rng: () => number, generation = 0) {
  return new FinnedSwimSeed().create(rng, generation);
}

export function createSeedTailSwimmer(rng: () => number, generation = 0) {
  return new TailSwimSeed().create(rng, generation);
}

export function createSeedDualPaddleSwimmer(rng: () => number, generation = 0) {
  return new DualPaddleSwimSeed().create(rng, generation);
}

export function createSeedAsymSwimmer(rng: () => number, generation = 0) {
  return new AsymSwimSeed().create(rng, generation);
}

export function createSwimSeed(rng: () => number, generation = 0, kind?: SwimSeedKind) {
  return swimSeedBank.create(rng, generation, kind);
}
