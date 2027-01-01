import type { BodyRhythm, NeuronSpec, RigidPart } from '../types.js';

/** What a body can feel. Pitch and roll are sines of the root's lean, 0 when upright. */
export interface Senses {
  /** Whether the part is touching the ground right now. */
  touching: (partId: string) => boolean;
  pitch: number;
  roll: number;
}

export interface JointDrive {
  /** Position within the joint's travel, -1 to 1. */
  command: number;
  /** Rate of change of `command`, per second. */
  velocity: number;
}

const DEFAULT_FREQUENCY = 0.7;
/** Fastest beat (per second), and the faster one jumpers are allowed. */
export const MAX_BEAT = 1.6;
export const MAX_PUSH_OFF_BEAT = 2.4;
/** Smooths touch so a foot chattering on the ground does not jerk the rhythm (seconds). */
const TOUCH_SMOOTHING = 0.05;
/** How quickly a joint pushed off beat by touch drifts back to its place (seconds). */
const REJOIN_TIME = 1;

export function beatFrequency(rhythm?: BodyRhythm): number {
  const fastest = rhythm?.pushOff ? MAX_PUSH_OFF_BEAT : MAX_BEAT;
  return Math.min(fastest, Math.max(0.15, rhythm?.frequency ?? DEFAULT_FREQUENCY));
}

/**
 * Hurry through one half of the cycle and linger in the other, keeping the same beat.
 * `rate` is how fast the new phase runs relative to the even one.
 */
export function snapPhase(phase: number, snap: number): { phase: number; rate: number } {
  if (snap === 0) return { phase, rate: 1 };
  const k = Math.exp(snap);
  const [c, s] = [Math.cos(phase / 2), k * Math.sin(phase / 2)];
  return { phase: 2 * Math.atan2(s, c), rate: k / (c * c + s * s) };
}

/** Whether a joint drives at this point of its sine wave: duty 1 always, 0.5 the upper half. */
export function driving(sine: number, duty: number): boolean {
  return duty >= 0.999 || sine > 1 - 2 * duty;
}

interface LinkedJoint {
  partId: string;
  genes: NeuronSpec;
  parent?: LinkedJoint;
  /** Phase at the start of the beat: all the delays from the root to here. */
  phase: number;
  /** This joint and everything beyond it, any of which may touch the ground. */
  limb: string[];
  touch: number;
  /** Phase picked up from touch, by this joint alone and with those it hangs from. */
  ownShift: number;
  shift: number;
  shiftRate: number;
}

/**
 * Central pattern generator: one beat for the whole body. Each joint trails the one it hangs
 * from by an evolved delay, so equal delays down a chain make a travelling wave, and moving
 * one joint in time carries everything beyond it along.
 *
 * Touch and tilt bend the pattern through evolved gains. With every gain at zero the
 * senses change nothing.
 */
export class LinkedRhythm {
  private readonly joints: LinkedJoint[] = [];
  private readonly byPart = new Map<string, LinkedJoint>();
  private readonly beat: number;
  private readonly snaps: boolean;
  private lean = { pitch: 0, roll: 0 };

  /** `parts` must list parents before children, as decoding does. */
  constructor(parts: RigidPart[], rhythm: BodyRhythm | undefined) {
    this.beat = 2 * Math.PI * beatFrequency(rhythm);
    this.snaps = !!rhythm?.pushOff;
    const above = new Map<string, LinkedJoint | undefined>();
    const chain = new Map<string, LinkedJoint[]>();
    for (const part of parts) {
      const genes = part.joint && part.neurons.find((n) => n.kind === 'linked');
      const parent = part.parentId === undefined ? undefined : above.get(part.parentId);
      const holders = (part.parentId && chain.get(part.parentId)) || [];
      if (!genes) {
        above.set(part.id, parent);
        chain.set(part.id, holders);
      } else {
        const joint: LinkedJoint = {
          partId: part.id,
          genes,
          parent,
          phase: (parent?.phase ?? 0) - (genes.delay ?? 0),
          limb: [],
          touch: 0,
          ownShift: 0,
          shift: 0,
          shiftRate: 0,
        };
        this.joints.push(joint);
        this.byPart.set(part.id, joint);
        above.set(part.id, joint);
        chain.set(part.id, [...holders, joint]);
      }
      for (const j of chain.get(part.id)!) j.limb.push(part.id);
    }
  }

  has(partId: string): boolean {
    return this.byPart.has(partId);
  }

  /** Where a joint is in its cycle at time `t` (radians). */
  phaseAt(partId: string, t: number): number {
    const j = this.byPart.get(partId)!;
    return this.beat * (j.genes.ratio ?? 1) * t + j.phase + j.shift;
  }

  /** Take in what the body feels at time `t`; call once per step. */
  sense(senses: Senses, t: number, dt: number): void {
    this.lean = { pitch: senses.pitch, roll: senses.roll };
    for (const j of this.joints) {
      const { touchPhase = 0, touchOffset = 0 } = j.genes;
      if (touchPhase !== 0 || touchOffset !== 0) {
        const contact = j.limb.some((id) => senses.touching(id)) ? 1 : 0;
        j.touch += (contact - j.touch) * Math.min(1, dt / TOUCH_SMOOTHING);
      }
      // Load on a foot pulls its rhythm toward (or away from) one point of the cycle, which is
      // enough for legs to fall into step with one another (Owaki et al. 2013)
      const rate =
        touchPhase * j.touch * Math.cos(this.phaseAt(j.partId, t)) - j.ownShift / REJOIN_TIME;
      j.ownShift += rate * dt;
      j.shiftRate = rate + (j.parent?.shiftRate ?? 0);
      j.shift = j.ownShift + (j.parent?.shift ?? 0);
    }
  }

  drive(partId: string, t: number): JointDrive {
    const j = this.byPart.get(partId)!;
    const { amplitude = 0.6, dutyCycle = 1, offset = 0, ratio = 1 } = j.genes;
    const { phase, rate } = snapPhase(this.phaseAt(partId, t), this.snaps ? (j.genes.snap ?? 0) : 0);
    const sine = Math.sin(phase);
    const on = driving(sine, Math.min(1, Math.max(0.15, dutyCycle))) ? amplitude : 0;
    const rest =
      offset +
      (j.genes.touchOffset ?? 0) * j.touch +
      (j.genes.pitchOffset ?? 0) * this.lean.pitch +
      (j.genes.rollOffset ?? 0) * this.lean.roll;
    return {
      command: Math.tanh(rest + on * sine),
      velocity: on * Math.cos(phase) * (this.beat * ratio + j.shiftRate) * rate,
    };
  }
}
