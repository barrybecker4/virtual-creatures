import type { NeuralController } from '../types.js';
import { beatFrequency } from './rhythm.js';

/** When to give up on a creature that is going nowhere. */
export interface StallRule {
  /** Never stop before this many simulated seconds. */
  minSeconds: number;
  /** A creature is stalled while it nets less than this (m) over one full motor cycle. */
  minProgress: number;
  /** Consecutive stalled cycles before stopping. */
  cycles: number;
}

const DEFAULT_CYCLE_SECONDS = 2;

/**
 * Longest oscillator period in the body. Progress is only judged over whole cycles, so a
 * creature with a slow stroke is not mistaken for one that is stuck.
 */
export function longestCycleSeconds(controller: NeuralController): number {
  let longest = 0;
  for (const { neurons } of controller.joints) {
    for (const n of neurons) {
      if (n.kind === 'linked') {
        longest = Math.max(longest, 1 / beatFrequency(controller.rhythm));
        continue;
      }
      if (n.kind !== 'oscillator') continue;
      longest = Math.max(longest, 1 / Math.min(1.6, Math.max(0.15, n.frequency ?? 0.7)));
    }
  }
  return longest || DEFAULT_CYCLE_SECONDS;
}

/** Tracks the centre of mass and reports when it has stopped getting anywhere. */
export class StallDetector {
  private readonly cycleSteps: number;
  private readonly minSteps: number;
  private readonly track: Array<[number, number, number]> = [];
  private stalledSteps = 0;

  constructor(
    private readonly rule: StallRule,
    cycleSeconds: number,
    dt: number,
  ) {
    this.cycleSteps = Math.max(1, Math.ceil(cycleSeconds / dt));
    this.minSteps = Math.ceil(rule.minSeconds / dt);
  }

  /** Record one step; true once the creature has been stalled for long enough. */
  update(com: [number, number, number]): boolean {
    const step = this.track.push([...com]) - 1;
    const before = this.track[step - this.cycleSteps];
    if (!before) return false;
    // Same point of the motor cycle, so swaying back and forth cancels out
    const progress = Math.hypot(com[0] - before[0], com[1] - before[1], com[2] - before[2]);
    this.stalledSteps = progress < this.rule.minProgress ? this.stalledSteps + 1 : 0;
    // `progress` already looks one cycle back, hence cycles - 1 more of staying stalled
    return step >= this.minSteps && this.stalledSteps > (this.rule.cycles - 1) * this.cycleSteps;
  }
}
