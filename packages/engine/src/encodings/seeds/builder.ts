import type { BodyEdge, BodyNode, Genotype, NeuronSpec } from '../../types.js';
import { uuid } from '../../util/rng.js';

/** Identity quaternion xyzw — attachment rotations are not a seed parameter. */
export const IDENTITY_ROT: [number, number, number, number] = [0, 0, 0, 1];

/** Default hinge envelope used when a seed does not override joint travel. */
export const DEFAULT_HINGE_LIMITS: [number, number] = [-0.8, 0.8];

/** Default hinge axis (local +Z). Seeds override this for gait / paddle kinematics. */
export const DEFAULT_HINGE_AXIS: [number, number, number] = [0, 0, 1];

/**
 * Shared graph construction for morphology seeds.
 *
 * Numbers written onto nodes here become fields on the genotype (`dimensions`,
 * `joint`, `neurons`, attachment `transform`). Mutation already perturbs those
 * fields; they do not need a parallel “template genome.” Seed literals are
 * starting points with RNG jitter, not frozen physics constants.
 */
export class DirectGraphBuilder {
  constructor(readonly rng: () => number) {}

  id(): string {
    return uuid(this.rng);
  }

  node(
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
        limits: [...DEFAULT_HINGE_LIMITS],
        axis: [...DEFAULT_HINGE_AXIS],
      },
      children: [],
      neurons,
    };
  }

  attach(
    nodes: Record<string, BodyNode>,
    parent: string,
    child: string,
    pos: [number, number, number],
    reflection?: boolean,
  ): void {
    const edge: BodyEdge = {
      childNodeId: child,
      transform: { position: pos, rotation: [...IDENTITY_ROT] },
      reflection,
    };
    nodes[parent]!.children.push(edge);
  }

  wrap(
    rootId: string,
    nodes: Record<string, BodyNode>,
    generation: number,
    template: string,
  ): Genotype {
    return {
      id: this.id(),
      encoding: 'direct-graph',
      data: { rootId, nodes },
      parentIds: [],
      generation,
      metadata: { seedTemplate: template },
    };
  }
}

/** Idle / torso oscillators: slow continuous drive (dutyCycle 1 unless specified). */
export function defaultNeurons(rng: () => number, dutyCycle = 1): NeuronSpec[] {
  return [
    {
      kind: 'oscillator',
      frequency: 0.45 + rng() * 0.7,
      phase: rng() * Math.PI * 2,
      amplitude: 0.45 + rng() * 0.4,
      dutyCycle,
    },
    { kind: 'motor', weight: 0.5 + rng() * 0.5 },
  ];
}

/** Land gait: gated oscillators so stance/swing is not a continuous thrash. */
export function gatedWalkNeurons(rng: () => number, phase?: number): NeuronSpec[] {
  return [
    {
      kind: 'oscillator',
      frequency: 0.5 + rng() * 0.35,
      phase: phase ?? rng() * Math.PI * 2,
      amplitude: 0.55 + rng() * 0.3,
      dutyCycle: 0.45 + rng() * 0.1,
    },
    { kind: 'motor', weight: 0.6 + rng() * 0.35 },
  ];
}

/** Water paddles: higher amplitude/weight, duty clamped to a useful stroke. */
export function paddleNeurons(
  rng: () => number,
  phase: number,
  frequency: number,
  dutyCycle?: number,
): NeuronSpec[] {
  const duty = dutyCycle ?? 0.5 + rng() * 0.2;
  return [
    {
      kind: 'oscillator',
      frequency,
      phase,
      amplitude: 0.75 + rng() * 0.2,
      dutyCycle: Math.min(0.7, Math.max(0.5, duty)),
    },
    { kind: 'motor', weight: 0.9 + rng() * 0.2 },
  ];
}
